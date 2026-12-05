BEGIN;

CREATE TABLE alembic_version (
    version_num VARCHAR(32) NOT NULL, 
    CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);

-- Running upgrade  -> b6ffa9873793

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE users (
    username VARCHAR(64) NOT NULL, 
    password_hash VARCHAR(256) NOT NULL, 
    phone VARCHAR(20), 
    id UUID NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id)
);

CREATE UNIQUE INDEX idx_users_phone_unique ON users (phone) WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX idx_users_username_unique ON users (username) WHERE deleted_at IS NULL;

CREATE TABLE discussions (
    owner_id UUID NOT NULL, 
    topic VARCHAR(256) NOT NULL, 
    duration INTEGER NOT NULL, 
    status VARCHAR(16) NOT NULL, 
    started_at TIMESTAMP WITH TIME ZONE, 
    ended_at TIMESTAMP WITH TIME ZONE, 
    id UUID NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_discussions_status CHECK (status IN ('pending', 'starting', 'running', 'completed', 'error')), 
    FOREIGN KEY(owner_id) REFERENCES users (id)
);

CREATE INDEX idx_discussions_user_created ON discussions (owner_id, created_at);

CREATE TABLE skills (
    owner_id UUID NOT NULL, 
    name VARCHAR(64) NOT NULL, 
    description TEXT NOT NULL, 
    file_path VARCHAR(512) NOT NULL, 
    tags VARCHAR[], 
    is_public BOOLEAN NOT NULL, 
    status VARCHAR(16) NOT NULL, 
    source_count INTEGER, 
    model_count INTEGER, 
    id UUID NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_skills_status CHECK (status IN ('generating', 'ready', 'error')), 
    FOREIGN KEY(owner_id) REFERENCES users (id)
);

CREATE INDEX idx_skills_owner_created ON skills (owner_id, created_at);

CREATE UNIQUE INDEX idx_skills_owner_name_unique ON skills (owner_id, name) WHERE deleted_at IS NULL;

CREATE INDEX idx_skills_public_created ON skills (is_public, created_at) WHERE deleted_at IS NULL;

CREATE TABLE audit_events (
    discussion_id UUID, 
    user_id UUID, 
    event_type VARCHAR(64) NOT NULL, 
    payload JSONB NOT NULL, 
    id UUID NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    FOREIGN KEY(discussion_id) REFERENCES discussions (id) ON DELETE SET NULL, 
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE SET NULL
);

CREATE INDEX idx_ae_discussion_created ON audit_events (discussion_id, created_at);

CREATE INDEX idx_ae_user_created ON audit_events (user_id, created_at);

CREATE TABLE discussion_agents (
    discussion_id UUID NOT NULL, 
    skill_id UUID NOT NULL, 
    id UUID NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    FOREIGN KEY(discussion_id) REFERENCES discussions (id) ON DELETE CASCADE, 
    FOREIGN KEY(skill_id) REFERENCES skills (id) ON DELETE RESTRICT
);

CREATE INDEX idx_da_discussion ON discussion_agents (discussion_id);

CREATE INDEX idx_da_skill ON discussion_agents (skill_id);

CREATE TABLE discussion_messages (
    discussion_id UUID NOT NULL, 
    round_number INTEGER NOT NULL, 
    agent_id UUID, 
    agent_name VARCHAR(64), 
    message_type VARCHAR(20) NOT NULL, 
    content TEXT NOT NULL, 
    confidence FLOAT, 
    id UUID NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    CONSTRAINT ck_dm_message_type CHECK (message_type IN ('host_intro', 'host_summary', 'agent_think', 'agent_speak', 'user_intervene')), 
    FOREIGN KEY(agent_id) REFERENCES skills (id) ON DELETE SET NULL, 
    FOREIGN KEY(discussion_id) REFERENCES discussions (id) ON DELETE CASCADE
);

CREATE INDEX idx_dm_discussion_round_created ON discussion_messages (discussion_id, round_number, created_at);

INSERT INTO alembic_version (version_num) VALUES ('b6ffa9873793') RETURNING alembic_version.version_num;

-- Running upgrade b6ffa9873793 -> 7883e7a9b2c1

ALTER TABLE audit_events ADD COLUMN level VARCHAR(4);

UPDATE audit_events SET level = COALESCE(payload->>'level', 'P2');

CREATE INDEX IF NOT EXISTS idx_ae_level_created ON audit_events (level, created_at DESC) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_ae_type_created ON audit_events (event_type, created_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE audit_admin_users (
    id UUID NOT NULL, 
    username VARCHAR(64) NOT NULL, 
    password_hash VARCHAR(256) NOT NULL, 
    display_name VARCHAR(128), 
    role VARCHAR(16) DEFAULT 'auditor' NOT NULL, 
    is_active BOOLEAN DEFAULT 'true' NOT NULL, 
    last_login_at TIMESTAMP WITH TIME ZONE, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    UNIQUE (username)
);

CREATE TABLE audit_access_log (
    id UUID NOT NULL, 
    admin_user_id UUID NOT NULL, 
    action VARCHAR(64) NOT NULL, 
    resource_type VARCHAR(64), 
    query_params JSONB, 
    ip_address VARCHAR(45), 
    user_agent TEXT, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    PRIMARY KEY (id)
);

CREATE INDEX idx_acl_admin_created ON audit_access_log USING btree (admin_user_id, created_at);

CREATE TABLE audit_retention_policy (
    id UUID NOT NULL, 
    name VARCHAR(128) NOT NULL, 
    level VARCHAR(4) NOT NULL, 
    hot_days INTEGER DEFAULT '90' NOT NULL, 
    warm_days INTEGER DEFAULT '365' NOT NULL, 
    archive_enabled BOOLEAN DEFAULT 'true' NOT NULL, 
    archive_method VARCHAR(16) DEFAULT 'delete' NOT NULL, 
    is_active BOOLEAN DEFAULT 'true' NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now(), 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now(), 
    PRIMARY KEY (id)
);

INSERT INTO audit_retention_policy (id, name, level, hot_days, warm_days) VALUES
        (uuid_generate_v4(), 'P0 安全事件', 'P0', 180, 730),
        (uuid_generate_v4(), 'P1 业务事件', 'P1', 90, 365),
        (uuid_generate_v4(), 'P2 一般事件', 'P2', 30, 90);

CREATE TABLE audit_integrity_rules (
    id UUID NOT NULL, 
    name VARCHAR(128) NOT NULL, 
    trigger_event VARCHAR(64) NOT NULL, 
    expected_event VARCHAR(64) NOT NULL, 
    max_delay_hours INTEGER DEFAULT '24' NOT NULL, 
    is_active BOOLEAN DEFAULT 'true' NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now(), 
    PRIMARY KEY (id)
);

INSERT INTO audit_integrity_rules (id, name, trigger_event, expected_event, max_delay_hours) VALUES
        (uuid_generate_v4(), '讨论创建必须结束', 'discussion.create', 'discussion_end', 24),
        (uuid_generate_v4(), '角色生成必须完成', 'skill.generate', 'skill.generate_complete', 2);

INSERT INTO audit_admin_users (id, username, password_hash, display_name, role, is_active)
        VALUES (uuid_generate_v4(), 'admin', '$2b$12$s612XbaIrkOBi86a2xaNWOURxZhdI4FvX4RazNU2DLvoycVH9cB8K', '超级管理员', 'superadmin', true);

UPDATE alembic_version SET version_num='7883e7a9b2c1' WHERE alembic_version.version_num = 'b6ffa9873793';

-- Running upgrade 7883e7a9b2c1 -> c91f4e8a3d2d

UPDATE audit_events SET level = 'P2';

UPDATE audit_events SET level = 'P0'
        WHERE event_type IN ('user.login', 'user.login_failed', 'skill.generate');

UPDATE audit_events SET level = 'P1'
        WHERE event_type IN (
            'user.register', 'skill.generate_complete', 'skill.generate_error',
            'skill.delete', 'skill.copy', 'discussion.create', 'discussion.error'
        );

UPDATE alembic_version SET version_num='c91f4e8a3d2d' WHERE alembic_version.version_num = '7883e7a9b2c1';

-- Running upgrade c91f4e8a3d2d -> 20260524_01

CREATE TABLE skill_generation_events (
    skill_id UUID NOT NULL, 
    owner_id UUID NOT NULL, 
    seq BIGINT NOT NULL, 
    level VARCHAR(16) NOT NULL, 
    message TEXT NOT NULL, 
    extra JSONB, 
    id UUID NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    FOREIGN KEY(owner_id) REFERENCES users (id) ON DELETE CASCADE, 
    FOREIGN KEY(skill_id) REFERENCES skills (id) ON DELETE CASCADE, 
    CONSTRAINT uq_sge_skill_seq UNIQUE (skill_id, seq)
);

CREATE INDEX idx_sge_skill_seq ON skill_generation_events (skill_id, seq);

CREATE INDEX idx_sge_owner_created ON skill_generation_events (owner_id, created_at);

UPDATE alembic_version SET version_num='20260524_01' WHERE alembic_version.version_num = 'c91f4e8a3d2d';

-- Running upgrade 20260524_01 -> 20261205_01

CREATE TABLE evaluations (
    id UUID NOT NULL, 
    owner_id UUID NOT NULL, 
    title VARCHAR(200) NOT NULL, 
    version INTEGER NOT NULL, 
    data JSON NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
    deleted_at TIMESTAMP WITH TIME ZONE, 
    PRIMARY KEY (id), 
    FOREIGN KEY(owner_id) REFERENCES users (id)
);

CREATE INDEX ix_evaluations_owner_id ON evaluations (owner_id);

UPDATE alembic_version SET version_num='20261205_01' WHERE alembic_version.version_num = '20260524_01';

COMMIT;

