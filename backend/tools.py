"""Aksi per-video tanpa render: download video, transkrip, deteksi momen.

Berjalan di thread latar dengan Job sendiri. Artefak di-cache per-URL di
DATA/tools/<hash>/ sehingga tahap berikutnya memakai ulang unduhan/transkrip.
"""
import hashlib
import json
import threading
import time
import uuid
from pathlib import Path

import db
import fetch
import keys
from config import DATA, DEFAULT_OUTPUT, FFPROBE
from proc import Cancelled, Job

_jobs: dict = {}
_lock = threading.Lock()
MAX_JOBS = 20


def _root(url: str) -> Path:
    key = hashlib.sha1(url.strip().encode("utf-8")).hexdigest()[:16]
    return DATA / "tools" / key


def _emit(jid: str, st: dict):
    def emit(kind, **kw):
        if kind == "log":
            line = str(kw.get("text") or "")
        elif kind == "progress":
            if kw.get("stage"):
                st["stage"] = kw["stage"]
            if kw.get("pct") is not None:
                st["pct"] = kw["pct"]
            line = f"[{st['stage']}] {kw.get('detail') or ''}"
        else:
            line = json.dumps(kw, ensure_ascii=False)[:200]
        with _lock:
            st["log"].append(line[-400:])
            del st["log"][:-120]
    return emit


def _probe_duration(path: Path) -> float:
    import subprocess
    try:
        p = subprocess.run(
            [str(FFPROBE), "-v", "error", "-show_entries", "format=duration",
             "-of", "json", str(path)],
            capture_output=True, timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if p.returncode == 0:
            return float(json.loads(p.stdout)["format"]["duration"])
    except Exception:  # noqa: BLE001
        pass
    return 0.0


def _tr_text(tr: dict) -> str:
    words = tr.get("words") or []
    if words and isinstance(words[0], dict):
        return " ".join(str(w.get("w") or w.get("word") or "") for w in words).strip()
    segs = tr.get("segments") or []
    return " ".join(str(s.get("text") or "") for s in segs).strip()


def _pipeline_cache(url: str, src=None, meta: dict | None = None, tr: dict | None = None):
    """Daftarkan video/transkrip ke cache global pipeline (.cache_videos)
    agar sesi 'Buat klip' berikutnya tidak mengunduh/mentranskrip ulang."""
    try:
        import pipeline
        outdir = db.get_settings().get("output_dir") or DEFAULT_OUTPUT
        if src is not None:
            pipeline._cache_store(outdir, url, Path(src), {
                "title": (meta or {}).get("title") or "",
                "channel": (meta or {}).get("channel") or "",
                "heatmap": (meta or {}).get("heatmap") or [], "url": url})
        if tr is not None:
            pipeline._cache_store_tr(outdir, url, tr)
    except Exception:  # noqa: BLE001
        pass  # cache opsional


def _ensure_audio(url, work, job, ev):
    """Unduh audio (sekali saja per URL) -> (path, meta dict)."""
    cands = sorted(work.glob("source_audio.*"),
                   key=lambda p: p.stat().st_size, reverse=True)
    if cands:
        return cands[0], None
    meta = fetch.download_audio(url, work, job, ev)
    return meta["path"], meta


def _transcribe_src(src: Path, dur: float, work: Path, job, ev, language):
    """Transkrip satu file media -> dict tr; cache ke transcript.json."""
    tf = work / "transcript.json"
    if tf.is_file():
        try:
            tr = json.loads(tf.read_text(encoding="utf-8"))
            if tr.get("words"):
                ev("log", text="Transkrip: memakai cache")
                return tr
        except Exception:  # noqa: BLE001
            pass
    st = db.get_settings()
    mode = st.get("transcribe_mode") or "groq"
    if mode == "offline":
        from whisper_local import transcribe_offline
        tr = transcribe_offline(src, dur, st.get("whisper_model") or "small",
                                language, job, ev)
    else:
        import transcribe
        tr = transcribe.transcribe_groq(src, dur, work, keys.get("groq"),
                                        language, job, ev)
    try:
        tf.write_text(json.dumps(tr, ensure_ascii=False), encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    return tr


def _ensure_transcript(url, work, job, ev, language):
    """Transkrip audio hasil unduh -> dict tr; cache ke transcript.json."""
    audio, meta = _ensure_audio(url, work, job, ev)
    dur = float((meta or {}).get("duration") or 0) or _probe_duration(audio)
    return _transcribe_src(audio, dur, work, job, ev, language)


def _work(jid, kind, url, opts):
    st = _jobs[jid]
    work = _root(url)
    work.mkdir(parents=True, exist_ok=True)
    job = Job()
    st["job"] = job
    ev = _emit(jid, st)
    try:
        if kind == "download":
            meta = fetch.download(url, work, "1080p", job, ev,
                                  language=opts.get("language"))
            st["result"] = {"ok": True, "title": meta.get("title"),
                            "channel": meta.get("channel"),
                            "file": str(meta["path"]),
                            "size_mb": round(meta["path"].stat().st_size / 1e6, 1)}
            _pipeline_cache(url, meta["path"], meta)
        elif kind == "full":
            # DOWNLOAD MOMEN: video penuh -> transkrip -> deteksi momen (satu job)
            meta = fetch.download(url, work, "1080p", job, ev,
                                  language=opts.get("language"))
            src = meta["path"]
            dur = _probe_duration(src)
            tr = _transcribe_src(src, dur, work, job, ev, opts.get("language"))
            st_g = db.get_settings()
            provider = st_g.get("provider") or "groq"
            model = st_g.get("model") or "llama-3.1-8b-instant"
            import detect
            found = detect.detect(
                tr, dur, int(opts.get("clip_count") or 5),
                str(opts.get("clip_duration") or "30-60"),
                provider, model, keys.get(provider), job, ev,
                heatmap=meta.get("heatmap") or [],
                prompt=(opts.get("prompt") or "") or None)
            moments = [{
                "start_s": round(float(c.get("start_s") or 0), 2),
                "end_s": round(float(c.get("end_s") or 0), 2),
                "title": c.get("hook_title") or c.get("title") or "",
                "score": c.get("score_total"),
                "reason": c.get("reason") or "",
            } for c in (found or [])]
            _pipeline_cache(url, src, meta, tr)
            st["result"] = {"ok": True, "title": meta.get("title"),
                            "channel": meta.get("channel"),
                            "file": str(src),
                            "size_mb": round(src.stat().st_size / 1e6, 1),
                            "duration": dur,
                            "words": len(tr.get("words") or []),
                            "language": tr.get("language"),
                            "text": _tr_text(tr)[:8000],
                            "count": len(moments), "moments": moments}
        else:
            language = opts.get("language")
            audio, meta = _ensure_audio(url, work, job, ev)
            dur = float((meta or {}).get("duration") or 0) or _probe_duration(audio)
            if kind == "transcribe":
                tr = _ensure_transcript(url, work, job, ev, language)
                _pipeline_cache(url, tr=tr)
                st["result"] = {"ok": True, "title": (meta or {}).get("title"),
                                "channel": (meta or {}).get("channel"),
                                "duration": dur,
                                "words": len(tr.get("words") or []),
                                "language": tr.get("language"),
                                "text": _tr_text(tr)[:20000],
                                "file": str(work / "transcript.json")}
            else:  # moments
                tr = _ensure_transcript(url, work, job, ev, language)
                _pipeline_cache(url, tr=tr)
                heatmap = (meta or {}).get("heatmap") or []
                st_g = db.get_settings()
                provider = st_g.get("provider") or "groq"
                model = st_g.get("model") or "llama-3.1-8b-instant"
                import detect
                found = detect.detect(
                    tr, dur, int(opts.get("clip_count") or 5),
                    str(opts.get("clip_duration") or "30-60"),
                    provider, model, keys.get(provider), job, ev,
                    heatmap=heatmap, prompt=(opts.get("prompt") or "") or None)
                moments = [{
                    "start_s": round(float(c.get("start_s") or 0), 2),
                    "end_s": round(float(c.get("end_s") or 0), 2),
                    "title": c.get("hook_title") or c.get("title") or "",
                    "score": c.get("score_total"),
                    "reason": c.get("reason") or "",
                } for c in (found or [])]
                st["result"] = {"ok": True, "count": len(moments),
                                "duration": dur, "moments": moments}
        with _lock:
            st["status"] = "done"
            st["pct"] = 100
    except Cancelled:
        with _lock:
            st["status"] = "cancelled"
            st["log"].append("Dibatalkan.")
    except Exception as e:  # noqa: BLE001
        with _lock:
            st["status"] = "error"
            st["error"] = str(e)[:500]
            st["log"].append(f"Error: {e}")


def run(kind: str, url: str, opts: dict | None = None) -> str:
    jid = uuid.uuid4().hex[:12]
    with _lock:
        # hanya 1 job tools yang berjalan: job baru menggantikan yang lama
        for old in list(_jobs.values()):
            if old["status"] == "running" and old.get("job"):
                old["job"].cancel()
        done = [k for k, v in _jobs.items()
                if v["status"] in ("done", "error", "cancelled")]
        for k in done[:-MAX_JOBS]:
            _jobs.pop(k, None)
        _jobs[jid] = {"id": jid, "kind": kind, "status": "running",
                      "stage": kind, "pct": 0, "log": [], "result": None,
                      "error": None, "created": time.time()}
    threading.Thread(target=_work, args=(jid, kind, url, opts or {}),
                     daemon=True).start()
    return jid


def list_jobs(limit: int = 10) -> list:
    with _lock:
        rows = sorted(_jobs.values(), key=lambda v: v.get("created", 0), reverse=True)[:limit]
        return [{"id": v["id"], "kind": v["kind"], "status": v["status"],
                 "stage": v.get("stage"), "pct": v.get("pct"), "error": v.get("error"),
                 "created": v.get("created"),
                 "log_tail": (v.get("log") or [])[-5:]} for v in rows]


def get(jid: str) -> dict | None:
    with _lock:
        st = _jobs.get(jid)
        if not st:
            return None
        return {k: v for k, v in st.items() if k != "job"}


def cancel(jid: str) -> bool:
    with _lock:
        st = _jobs.get(jid)
        job = st.get("job") if st else None
    if job:
        job.cancel()
        return True
    return False
