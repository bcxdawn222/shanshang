CREATE TABLE agent_turn (
    id INTEGER PRIMARY KEY,
    turn_id TEXT NOT NULL UNIQUE,
    device_id INTEGER NOT NULL REFERENCES device(id),
    client_turn_id TEXT NOT NULL CHECK(length(client_turn_id) BETWEEN 8 AND 64),
    input_kind TEXT NOT NULL CHECK(input_kind IN ('audio', 'text')),
    input_sha256 TEXT NOT NULL CHECK(length(input_sha256) = 64),
    usage_date TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running', 'done', 'failed', 'rejected')),
    page TEXT NOT NULL CHECK(page IN ('home', 'recommend', 'recommend_result', 'tryon', 'other')),
    generation INTEGER NOT NULL CHECK(generation >= 0),
    provider TEXT NOT NULL CHECK(provider IN ('mock', 'dashscope', 'openai_compat')),
    transcript TEXT CHECK(length(transcript) <= 200),
    reply_text TEXT CHECK(length(reply_text) <= 200),
    command_id TEXT UNIQUE,
    command_tool TEXT CHECK(command_tool IN ('recommend_garments', 'try_on_garment', 'tryon_step', 'take_snapshot')),
    command_args TEXT CHECK(length(command_args) <= 512),
    command_state TEXT CHECK(command_state IN ('accepted', 'completed', 'confirmed_pending', 'busy', 'rejected', 'failed')),
    command_reason TEXT CHECK(length(command_reason) <= 32),
    ack_at INTEGER,
    res_asr_ms INTEGER NOT NULL DEFAULT 0 CHECK(res_asr_ms >= 0),
    res_in_tokens INTEGER NOT NULL DEFAULT 0 CHECK(res_in_tokens >= 0),
    res_out_tokens INTEGER NOT NULL DEFAULT 0 CHECK(res_out_tokens >= 0),
    res_tts_chars INTEGER NOT NULL DEFAULT 0 CHECK(res_tts_chars >= 0),
    res_cost_micro INTEGER NOT NULL DEFAULT 0 CHECK(res_cost_micro >= 0),
    asr_ms INTEGER NOT NULL DEFAULT 0 CHECK(asr_ms >= 0),
    in_tokens INTEGER NOT NULL DEFAULT 0 CHECK(in_tokens >= 0),
    out_tokens INTEGER NOT NULL DEFAULT 0 CHECK(out_tokens >= 0),
    tts_chars INTEGER NOT NULL DEFAULT 0 CHECK(tts_chars >= 0),
    cost_micro INTEGER NOT NULL DEFAULT 0 CHECK(cost_micro >= 0),
    tts_state TEXT NOT NULL DEFAULT 'none' CHECK(tts_state IN ('none', 'reserved', 'done', 'released')),
    error_code TEXT CHECK(length(error_code) <= 32),
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    settled_at INTEGER,
    UNIQUE(device_id, client_turn_id)
);
CREATE INDEX idx_agent_turn_device_time ON agent_turn(device_id, created_at);
CREATE INDEX idx_agent_turn_open ON agent_turn(created_at)
    WHERE state = 'running' OR tts_state = 'reserved';
CREATE INDEX idx_agent_turn_retention ON agent_turn(created_at);

CREATE TABLE agent_daily_usage (
    usage_date TEXT NOT NULL,
    device_id INTEGER NOT NULL CHECK(device_id >= 0),
    turns INTEGER NOT NULL DEFAULT 0 CHECK(turns >= 0),
    asr_ms INTEGER NOT NULL DEFAULT 0 CHECK(asr_ms >= 0),
    in_tokens INTEGER NOT NULL DEFAULT 0 CHECK(in_tokens >= 0),
    out_tokens INTEGER NOT NULL DEFAULT 0 CHECK(out_tokens >= 0),
    tts_chars INTEGER NOT NULL DEFAULT 0 CHECK(tts_chars >= 0),
    cost_micro INTEGER NOT NULL DEFAULT 0 CHECK(cost_micro >= 0),
    warn_at INTEGER,
    exhausted_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(usage_date, device_id)
);
