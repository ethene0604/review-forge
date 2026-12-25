"""Archived project handoff. Archive filenames never derive from user input."""

import io
import json
from zipfile import ZIP_DEFLATED, ZipFile


def bundle(project: dict) -> bytes:
    out = io.BytesIO()
    with ZipFile(out, "w", compression=ZIP_DEFLATED) as archive:

        def write(path, value):
            archive.writestr(path, json.dumps(value, ensure_ascii=False, indent=2))

        manifest = {
            key: project[key]
            for key in ("id", "version", "iteration", "previous_id", "brief", "interview", "answers", "plan")
            if key in project
        }
        manifest["files"] = []
        archive.writestr(
            "README.txt",
            "MADF 交付记录\n开发与测试内容均为草案，平台未执行。评测来自导入的记录。请在分享前复查敏感信息。",
        )
        for number, item in enumerate(project["work"], 1):
            prefix = f"tasks/{number:02d}/"
            for key in ("code", "tests"):
                if item.get(key):
                    path = prefix + key + ".txt"
                    archive.writestr(path, item[key])
                    manifest["files"].append(path)
            write(
                prefix + "verification.json",
                {k: item[k] for k in ("status", "version", "origin", "scores") if k in item},
            )
        if project.get("changes"):
            write("changes.json", project["changes"])
            manifest["files"].append("changes.json")
        write("manifest.json", manifest)
        write(
            "decisions.json",
            [e for e in project["events"] if e["action"] in {"pass", "fail", "reopen", "accept"}],
        )
    return out.getvalue()
