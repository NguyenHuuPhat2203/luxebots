"""Build a sample hrstcrew home with hrstcrew's own code (no model, no network).

    HRSTCREW_HOME=<out> python make_hrstcrew_home.py <out>

One feature through the spec and plan gates, one fact in the memory graph, a CRLF
settings.json, a telegram.json that is on, a fake credential file in claude/.
Run it from a temp working directory, never with a real home as <out>.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, "D:/Work/hrst-ai-multi-agent-coding")

from hrstcrew.home import project_dir  # noqa: E402
from hrstcrew.memory import Graph, Who  # noqa: E402
from hrstcrew.orchestrator import Event, EventKind, EventStore, Links, UiLog  # noqa: E402

SPEC = {"title": "Fixture", "user_stories": ["s"],
        "acceptance_criteria": [{"text": "ac1", "verify": "read"}], "questions": []}  # fmt: skip
PLAN = {"tasks": [{"id": "api", "role": "software-engineer", "instruction": "api",
                   "depends_on": [], "files": ["api.py"]}]}  # fmt: skip


def main(out: Path) -> None:
    repo = Path("C:/fixture-repo")
    project = project_dir(repo)
    project.mkdir(parents=True)
    store = EventStore(project / "events.db")
    fid = "f1ae0001"

    def add(kind: EventKind, payload: dict) -> None:
        store.append(Event(fid, kind, payload))

    add(EventKind.REQUESTED, {"request": "add X"})
    add(EventKind.AGENT_FINISHED, {"role": "business-analyst", "task_id": None, "output": SPEC, "cost_usd": 0.5})
    add(EventKind.APPROVED, {"gate": "spec", "task_id": None})
    add(EventKind.AGENT_FINISHED, {"role": "tech-lead", "task_id": None, "output": PLAN, "cost_usd": 0.5})
    add(EventKind.APPROVED, {"gate": "plan", "task_id": None})
    UiLog(project / "events.db").append(fid, {"type": "notify", "feature_id": fid, "text": "hello"})
    Links(project / "links.json").touch("web:1", fid, False)
    graph = Graph(project / "memory.db", repo)
    graph.feature(fid, "Fixture", "add X")
    r = graph.remember(Who("developer", chat="web:1"), "API limit is 10 per second",
                       "decision", [fid], "decided")  # fmt: skip
    assert r.startswith("remembered"), r
    (project / "sessions.json").write_text("{}", encoding="utf-8")
    (project / "repo.txt").write_text(str(repo.resolve()), encoding="utf-8")
    (project / "memory").mkdir()
    (project / "memory" / "MEMORY.md").write_text("# notes\n", encoding="utf-8")
    (out / "settings.json").write_bytes(b'{\r\n  "developer": {"model": "haiku", "effort": null}\r\n}\r\n')
    (out / "telegram.json").write_text(json.dumps({"token": "t0k3n", "on": True, "allowed": [1], "reports": True}), encoding="utf-8")
    (out / "inbox.token").write_text("secret", encoding="utf-8")
    (out / "claude" / "projects").mkdir(parents=True)
    (out / "claude" / ".credentials.json").write_text('{"fake": true}', encoding="utf-8")
    (out / "claude" / "projects" / "t.jsonl").write_text("{}\n", encoding="utf-8")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
