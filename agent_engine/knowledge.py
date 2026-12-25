"""Bounded, project-local retrieval over customer documents. No SQL execution."""

import csv
import io
import json
import re
from collections import Counter
from pathlib import Path

from pydantic import BaseModel, Field


class Source(BaseModel):
    name: str = Field(min_length=1, max_length=120, pattern=r"^[^/\\\x00-\x1f]+$")
    text: str = Field(min_length=1, max_length=64000)


def profile(source):
    text = source.text.lstrip("\ufeff").strip()
    if not text or "\0" in text or len(text.encode()) > 64000:
        raise ValueError("资料必须是 1 至 64000 字节的 UTF-8 文本")
    suffix = Path(source.name).suffix.lower()
    if suffix == ".csv":
        try:
            rows = csv.reader(io.StringIO(text), strict=True)
            headers = [h.strip() for h in next(rows)]
            if not all(headers) or len(headers) > 80 or len(set(headers)) != len(headers):
                raise ValueError("CSV 表头必须非空、唯一且最多 80 列")
            missing = Counter()
            count = 0
            for count, row in enumerate(rows, 1):
                if len(row) != len(headers):
                    raise ValueError(f"CSV 第 {count + 1} 条记录列数不一致")
                missing.update(key for key, v in zip(headers, row, strict=True) if not v.strip())
        except csv.Error as exc:
            raise ValueError("CSV 格式错误") from exc
        summary = f"{count} 行 · {len(headers)} 列\n" + "\n".join(f"{h} · 空值 {missing[h]}" for h in headers)
        # No raw sample rows in project storage or model prompts.
        text = summary
    elif suffix == ".sql":
        tables = re.findall(r'(?i)\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([\w."\x60]+)', text)
        summary = "建表语句候选 · " + ("、".join(tables[:30]) or "未识别")
    elif suffix == ".json":
        try:
            obj = json.loads(text)
        except (ValueError, RecursionError) as exc:
            raise ValueError("JSON 格式错误") from exc
        if not isinstance(obj, (dict, list)):
            raise ValueError("请提供 JSON 对象或数组")
        summary = (
            "顶层字段 · " + "、".join(list(obj)[:30]) if isinstance(obj, dict) else f"数组 · {len(obj)} 项"
        )
    elif suffix in {".md", ".txt"}:
        summary = f"文本 · {len(text.splitlines())} 行"
    else:
        raise ValueError("支持 MD、TXT、SQL、CSV、JSON")
    return {"name": source.name, "text": text, "summary": summary[:1800]}


def tokens(text):
    words = re.findall(r"[a-z0-9_]+|[一-鿿]+", text.lower())
    return {
        part
        for w in words
        for part in ([w] if w.isascii() or len(w) == 1 else [w[i : i + 2] for i in range(len(w) - 1)])
    }


def retrieve(sources, query, limit=4):
    terms = tokens(query)
    candidates = []
    for doc in sources:
        body = doc["text"]
        for i, start in enumerate(range(0, len(body), 640)):
            chunk = body[start : start + 720]
            score = len(terms & tokens(doc["name"] + " " + chunk))
            if score or not query.strip():
                candidates.append((score, i, {"ref": f"{doc['name']}#{i + 1}", "excerpt": chunk}))
    candidates.sort(key=lambda entry: (-entry[0], entry[1]))
    return [item for _, _, item in candidates[:limit]]


def grounding(data, query):
    sources = data.get("sources", [])
    if not sources:
        return {}
    return {
        "catalog": [{"name": s["name"], "summary": s["summary"][:500]} for s in sources],
        "evidence": retrieve(sources, query) or retrieve(sources, ""),
    }
