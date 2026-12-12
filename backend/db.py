"""Akses SQLite. Satu koneksi per thread, WAL mode, foreign keys ON."""
import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone

from config import DATA, DB_PATH, SCHEMA

_local = threading.local()


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def new_id() -> str:
    return str(uuid.uuid4())


def conn() -> sqlite3.Connection:
    c = getattr(_local, "conn", None)
    if c is None:
        DATA.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode = WAL")
        c.execute("PRAGMA busy_timeout = 30000")
        c.execute("PRAGMA foreign_keys = ON")
        _local.conn = c
    return c


def init():
    c = conn()
    exists = c.execute("SELECT 1 FROM sqlite_master WHERE name='sessions'").fetchone()
    if not exists:
        c.executescript(SCHEMA.read_text(encoding="utf-8"))
    _migrate(c)
    c.executescript(SCHEMA.with_name("export_schema.sql").read_text(encoding="utf-8"))
    c.executescript(SCHEMA.with_name("brand_schema.sql").read_text(encoding="utf-8"))
    c.executescript(SCHEMA.with_name("schedule_schema.sql").read_text(encoding="utf-8"))
    # sesi yang terputus karena app ditutup paksa: tandai error, jangan menggantung
    c.execute(
        "UPDATE sessions SET stage='error', error='App ditutup saat proses berjalan', updated_at=? "
        "WHERE stage IN ('queued','fetch','transcribe','detect','fetch_clips','render')",
        (now(),),
    )
    c.execute("UPDATE clips SET status='failed', error='App ditutup saat render' WHERE status IN ('pending','tracking','rendering')")
    # Normalisasi sesi lama: provider Gemini -> Groq, mode transkrip lama -> groq
    try:
        c.execute("UPDATE sessions SET provider='groq', model='llama-3.1-8b-instant' WHERE provider='gemini'")
        c.execute("UPDATE sessions SET transcribe_mode='groq' WHERE transcribe_mode IN ('online','gemini')")
    except sqlite3.Error:
        pass
    # upload yang terputus karena app ditutup: jadwalkan ulang
    c.execute("UPDATE upload_queue SET status='scheduled', updated_at=? WHERE status='uploading'", (now(),))
    # caption_styles: pastikan kolom NOT NULL tidak pernah NULL (DB lama/korup)
    for col, dflt in (("highlight_color", "#FACC15"), ("color", "#FFFFFF"),
                      ("font_family", "Arial"), ("outline_color", "#000000")):
        try:
            c.execute(f"UPDATE caption_styles SET {col}=? WHERE {col} IS NULL", (dflt,))
        except sqlite3.Error:
            pass
    try:
        c.execute("UPDATE caption_styles SET font_size=88 WHERE font_size IS NULL")
    except sqlite3.Error:
        pass
    c.commit()


def _migrate(c):
    """Tambah kolom baru ke DB versi lama (ALTER TABLE ADD COLUMN aman dijalankan ulang)."""
    scols = {r[1] for r in c.execute("PRAGMA table_info(sessions)")}
    if "opts" not in scols:
        c.execute("ALTER TABLE sessions ADD COLUMN opts TEXT NOT NULL DEFAULT '{}'")
    if "heatmap" not in scols:
        c.execute("ALTER TABLE sessions ADD COLUMN heatmap TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(heatmap))")
    cols = {r[1] for r in c.execute("PRAGMA table_info(clips)")}
    if "format_options" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN format_options TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(format_options))")
    if "title_overlay" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN title_overlay INTEGER NOT NULL DEFAULT 0 CHECK (title_overlay IN (0,1))")
    if "gaming_crop" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN gaming_crop TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(gaming_crop))")
    if "hook_clip_on" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN hook_clip_on INTEGER NOT NULL DEFAULT 0 CHECK (hook_clip_on IN (0,1))")
    if "peak_s" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN peak_s REAL")
    if "hook_seconds" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN hook_seconds REAL NOT NULL DEFAULT 0")
    if "hook_transition" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN hook_transition TEXT NOT NULL DEFAULT 'fade'")
    if "hook_sound" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN hook_sound TEXT NOT NULL DEFAULT 'none'")
    if "heat_score" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN heat_score INTEGER NOT NULL DEFAULT 0 CHECK (heat_score BETWEEN 0 AND 100)")
    if "segments" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN segments TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(segments))")
    if "source_channel" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN source_channel TEXT")
    if "title_options" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN title_options TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(title_options))")
    if "needs_review" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1))")
    if "title_pending" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN title_pending INTEGER NOT NULL DEFAULT 0 CHECK (title_pending IN (0,1))")
    if "manual_title" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN manual_title TEXT")
    if "src_path" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN src_path TEXT")
    if "src_dur" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN src_dur REAL")
    if "local_words" not in cols:
        c.execute("ALTER TABLE clips ADD COLUMN local_words TEXT NOT NULL DEFAULT ''")
    cstyle_cols = {r[1] for r in c.execute("PRAGMA table_info(caption_styles)")}
    if "template" not in cstyle_cols:
        c.execute("ALTER TABLE caption_styles ADD COLUMN template TEXT NOT NULL DEFAULT ''")
    # frame_templates: penanda template bawaan
    try:
        ft_cols = {r[1] for r in c.execute("PRAGMA table_info(frame_templates)")}
        if ft_cols and "builtin" not in ft_cols:
            c.execute("ALTER TABLE frame_templates ADD COLUMN builtin INTEGER NOT NULL DEFAULT 0")
    except sqlite3.Error:
        pass
    # channel_presets: logo dihapus dari sistem — drop kolom logo bila ada
    try:
        cp_cols = {r[1] for r in c.execute("PRAGMA table_info(channel_presets)")}
        for col in ("logo_file", "logo_w", "logo_h"):
            if col in cp_cols:
                try:
                    c.execute(f"ALTER TABLE channel_presets DROP COLUMN {col}")
                except sqlite3.OperationalError:
                    pass
    except sqlite3.Error:
        pass
    c.commit()
    _migrate_sessions_duration_check(c)
    _migrate_clips_format(c)
    _migrate_cstyle_template_check(c)


def _migrate_clips_format(c):
    """Bangun ulang tabel clips bila CHECK format-nya belum memuat 'original'."""
    row_ = c.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='clips'").fetchone()
    if not row_ or not row_[0] or "'original'" in row_[0]:
        return
    c.commit()
    c.execute("PRAGMA foreign_keys = OFF")
    try:
        c.execute("BEGIN")
        c.execute(
            """CREATE TABLE clips_new (
              id            TEXT PRIMARY KEY,
              session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
              rank          INTEGER NOT NULL,
              start_s       REAL NOT NULL,
              end_s         REAL NOT NULL,
              score_total   INTEGER NOT NULL CHECK (score_total BETWEEN 0 AND 100),
              score_hook    INTEGER NOT NULL CHECK (score_hook BETWEEN 0 AND 100),
              score_flow    INTEGER NOT NULL CHECK (score_flow BETWEEN 0 AND 100),
              score_value   INTEGER NOT NULL CHECK (score_value BETWEEN 0 AND 100),
              heat_score    INTEGER NOT NULL DEFAULT 0 CHECK (heat_score BETWEEN 0 AND 100),
              reason        TEXT,
              hook_title    TEXT NOT NULL,
              title_options TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(title_options)),
              format        TEXT NOT NULL DEFAULT 'face916'
                CHECK (format IN ('face916','blurbg916','square','landscape','gaming916','template916','original')),
              face_tracking INTEGER NOT NULL DEFAULT 1 CHECK (face_tracking IN (0,1)),
              subtitle_on   INTEGER NOT NULL DEFAULT 1 CHECK (subtitle_on IN (0,1)),
              title_overlay INTEGER NOT NULL DEFAULT 0 CHECK (title_overlay IN (0,1)),
              hook_clip_on  INTEGER NOT NULL DEFAULT 0 CHECK (hook_clip_on IN (0,1)),
              peak_s        REAL,
              hook_seconds  REAL NOT NULL DEFAULT 0,
              hook_transition TEXT NOT NULL DEFAULT 'fade',
              hook_sound    TEXT NOT NULL DEFAULT 'none',
              segments      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(segments)),
              caption_style_id TEXT REFERENCES caption_styles(id) ON DELETE SET NULL,
              caption_overrides TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(caption_overrides)),
              gaming_split  REAL NOT NULL DEFAULT 0.40 CHECK (gaming_split BETWEEN 0.25 AND 0.60),
              gaming_crop   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(gaming_crop)),
              resolution    TEXT NOT NULL DEFAULT '1080p' CHECK (resolution IN ('720p','1080p','2k','4k')),
              source_channel TEXT,
              needs_review  INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1)),
              title_pending INTEGER NOT NULL DEFAULT 0 CHECK (title_pending IN (0,1)),
              manual_title  TEXT,
              src_path      TEXT,
              src_dur       REAL,
              local_words   TEXT NOT NULL DEFAULT '',
              status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','tracking','rendering','done','failed','cancelled')),
              error         TEXT,
              output_path   TEXT,
              thumb_path    TEXT,
              created_at    TEXT NOT NULL,
              updated_at    TEXT NOT NULL,
              format_options TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(format_options)),
              CHECK (end_s > start_s),
              UNIQUE (session_id, rank)
            )"""
        )
        cols = [r[1] for r in c.execute("PRAGMA table_info(clips)")]
        col_list = ", ".join(cols)
        c.execute(f"INSERT INTO clips_new ({col_list}) SELECT {col_list} FROM clips")
        c.execute("DROP TABLE clips")
        c.execute("ALTER TABLE clips_new RENAME TO clips")
        c.execute("CREATE INDEX IF NOT EXISTS clips_session_idx ON clips (session_id, score_total DESC)")
        c.execute("CREATE INDEX IF NOT EXISTS clips_status_idx ON clips (status)")
        c.execute("CREATE INDEX IF NOT EXISTS clips_style_idx ON clips (caption_style_id)")
        c.commit()
    except Exception:
        c.rollback()
        raise
    finally:
        c.execute("PRAGMA foreign_keys = ON")


def _migrate_sessions_duration_check(c):
    """Bangun ulang tabel sessions bila CHECK constraint-nya versi lama
    (clip_duration tanpa '90'/'60-90', atau transcribe_mode tanpa 'gemini')."""
    row_ = c.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='sessions'").fetchone()
    if not row_ or not row_[0]:
        return
    # Cek per-baris kolom — jangan cari token di seluruh SQL karena komentar
    # (mis. "-- 'groq' | 'gemini'") bisa memicu false-positive dan migrasi
    # di-skip sehingga CHECK constraint lama tetap menolak 'gemini'.
    lines = [l for l in row_[0].splitlines() if l.strip()]

    def col_has(col: str, token: str) -> bool:
        return any(col in l and token in l for l in lines)

    if (col_has("clip_duration", "'90'") and col_has("transcribe_mode", "'gemini'")
            and col_has("transcribe_mode", "'groq'") and col_has("clip_count", "20")):
        return
    c.commit()
    c.execute("PRAGMA foreign_keys = OFF")
    try:
        c.execute("BEGIN")
        c.execute(
            """CREATE TABLE sessions_new (
              id            TEXT PRIMARY KEY,
              source_type   TEXT NOT NULL CHECK (source_type IN ('url','file')),
              source_url    TEXT,
              source_path   TEXT,
              title         TEXT,
              duration_s    REAL,
              width         INTEGER,
              height        INTEGER,
              fps           REAL,
              audio_track   INTEGER NOT NULL DEFAULT 0,
              language      TEXT,
              provider      TEXT NOT NULL,
              model         TEXT NOT NULL,
              transcribe_mode TEXT NOT NULL CHECK (transcribe_mode IN ('offline','online','gemini','groq')),
              clip_count    INTEGER NOT NULL DEFAULT 5 CHECK (clip_count BETWEEN 1 AND 20),
              clip_duration TEXT NOT NULL DEFAULT '30-60' CHECK (clip_duration IN ('30','60','90','30-60','60-90')),
              stage         TEXT NOT NULL DEFAULT 'queued'
                CHECK (stage IN ('queued','fetch','transcribe','detect','fetch_clips','render','done','error','cancelled')),
              error         TEXT,
              output_dir    TEXT NOT NULL,
              opts          TEXT NOT NULL DEFAULT '{}',
              heatmap       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(heatmap)),
              created_at    TEXT NOT NULL,
              updated_at    TEXT NOT NULL,
              CHECK ((source_type = 'url' AND source_url IS NOT NULL) OR (source_type = 'file' AND source_path IS NOT NULL))
            )"""
        )
        old_cols = [r[1] for r in c.execute("PRAGMA table_info(sessions)")]
        col_list = ", ".join(old_cols)
        c.execute(f"INSERT INTO sessions_new ({col_list}) SELECT {col_list} FROM sessions")
        c.execute("DROP TABLE sessions")
        c.execute("ALTER TABLE sessions_new RENAME TO sessions")
        c.execute("CREATE INDEX IF NOT EXISTS sessions_created_idx ON sessions (created_at DESC)")
        c.execute("CREATE INDEX IF NOT EXISTS sessions_stage_idx ON sessions (stage)")
        c.commit()
    except Exception:
        c.rollback()
        raise
    finally:
        c.execute("PRAGMA foreign_keys = ON")


def _migrate_cstyle_template_check(c):
    """Bangun ulang caption_styles bila CHECK template belum memuat 'hollow'."""
    row_ = c.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='caption_styles'").fetchone()
    if not row_ or not row_[0] or "'hollow'" in row_[0]:
        return
    c.commit()
    c.execute("PRAGMA foreign_keys = OFF")
    try:
        c.execute("BEGIN")
        c.execute(
            """CREATE TABLE caption_styles_new (
              id              TEXT PRIMARY KEY,
              name            TEXT NOT NULL UNIQUE,
              builtin         INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0,1)),
              font_family     TEXT NOT NULL,
              font_size       INTEGER NOT NULL CHECK (font_size BETWEEN 20 AND 200),
              color           TEXT NOT NULL,
              highlight_color TEXT NOT NULL,
              outline_color   TEXT NOT NULL DEFAULT '#000000',
              outline_px      INTEGER NOT NULL DEFAULT 4,
              bold            INTEGER NOT NULL DEFAULT 1 CHECK (bold IN (0,1)),
              uppercase       INTEGER NOT NULL DEFAULT 0 CHECK (uppercase IN (0,1)),
              box             INTEGER NOT NULL DEFAULT 0 CHECK (box IN (0,1)),
              words_per_line  INTEGER NOT NULL DEFAULT 0,
              position_y      REAL NOT NULL DEFAULT 0.70 CHECK (position_y BETWEEN 0 AND 1),
              template        TEXT NOT NULL DEFAULT '' CHECK (template IN ('','bounce','box','karaoke','berita','comic','thin','hollow')),
              created_at      TEXT NOT NULL,
              updated_at      TEXT NOT NULL
            )"""
        )
        cols = [r[1] for r in c.execute("PRAGMA table_info(caption_styles)")]
        col_list = ", ".join(cols)
        c.execute(f"INSERT INTO caption_styles_new ({col_list}) SELECT {col_list} FROM caption_styles")
        c.execute("DROP TABLE caption_styles")
        c.execute("ALTER TABLE caption_styles_new RENAME TO caption_styles")
        c.commit()
    except Exception:
        c.rollback()
        raise
    finally:
        c.execute("PRAGMA foreign_keys = ON")


def row(r):
    return dict(r) if r is not None else None


def one(sql, args=()):
    return row(conn().execute(sql, args).fetchone())


def all_(sql, args=()):
    return [dict(r) for r in conn().execute(sql, args).fetchall()]


def exec_(sql, args=()):
    c = conn()
    c.execute(sql, args)
    c.commit()


def update(table: str, id_: str, fields: dict, key: str = "id", *, transaction=None):
    if not fields:
        return
    fields = {**fields}
    if table in ("sessions", "clips", "caption_styles"):
        fields["updated_at"] = now()
    cols = ", ".join(f"{k}=?" for k in fields)
    execute = exec_ if transaction is None else transaction.execute
    execute(f"UPDATE {table} SET {cols} WHERE {key}=?", (*fields.values(), id_))


# ---------- settings (key-value JSON) ----------

DEFAULT_SETTINGS = {
    "provider": "groq",
    "model": "llama-3.1-8b-instant",
    "transcribe_mode": "groq",
    "output_dir": None,  # None = Videos\Klipku
    "clip_count": 5,
    "clip_duration": "30-60",
    "resolution": "1080p",
    "caption_style_id": "builtin-sinema",
    "whisper_model": "small",
    "watermark": {"mode": "off", "text": "", "position": "tr", "opacity": 0.85, "size": 0.18},
    "cookies_mode": "off",
    "cookies_browser": "firefox",
    "theme": "dark",
    "welcome_seen": False,
    "groq_model_order": ["qwen/qwen3.8-27b", "openai/gpt-oss-120b",
                         "openai/gpt-oss-20b", "allam-2-7b"],
    "title_examples": "",  # contoh judul favorit user (satu per baris) — AI meniru gaya
}


def get_settings() -> dict:
    out = dict(DEFAULT_SETTINGS)
    for r in all_("SELECT key, value FROM settings"):
        out[r["key"]] = json.loads(r["value"])
    # Normalisasi provider/mode lama: Gemini & 'online' -> Groq
    if out.get("provider") == "gemini":
        out["provider"] = "groq"
        if str(out.get("model") or "").startswith("gemini"):
            out["model"] = DEFAULT_SETTINGS["model"]
    if out.get("transcribe_mode") in ("online", "gemini"):
        out["transcribe_mode"] = "groq"
    return out


def set_setting(key: str, value):
    exec_(
        "INSERT INTO settings(key, value, updated_at) VALUES(?,?,?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
        (key, json.dumps(value), now()),
    )
