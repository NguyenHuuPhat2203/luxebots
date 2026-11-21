"""Build a sample hrstcrew home with hrstcrew's own code (no model, no network).

    HRSTCREW_HOME=<out> python make_hrstcrew_home.py <out>

One feature through the spec and plan gates, one fact in the memory graph, a CRLF
settings.json, a telegram.json that is on, a fake credential file in claude/, the inbox's
mail store (inbox.db) and mock mailbox (inbox-mock/), a company server user's project
(users/alice/projects/web/, `cwd/` empty) and a stray file in each project folder.
Run it from a temp working directory, never with a real home as <out>.
"""

import json
import sys
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, "D:/Work/hrst-ai-multi-agent-coding")

from hrstcrew.home import project_dir  # noqa: E402
from hrstcrew.inbox import Mail, MockSource, _Store  # noqa: E402
from hrstcrew.memory import Graph, Who  # noqa: E402
from hrstcrew.orchestrator import Event, EventKind, EventStore, Links, UiLog  # noqa: E402

SPEC = {"title": "Fixture", "user_stories": ["s"],
        "acceptance_criteria": [{"text": "ac1", "verify": "read"}], "questions": []}  # fmt: skip
PLAN = {"tasks": [{"id": "api", "role": "software-engineer", "instruction": "api",
                   "depends_on": [], "files": ["api.py"]}]}  # fmt: skip


def feature(project: Path, fid: str) -> EventStore:
    """One feature through the spec and plan gates, and a line in the chat's log."""
    store = EventStore(project / "events.db")

    def add(kind: EventKind, payload: dict) -> None:
        store.append(Event(fid, kind, payload))

    add(EventKind.REQUESTED, {"request": "add X"})
    add(EventKind.AGENT_FINISHED, {"role": "business-analyst", "task_id": None, "output": SPEC, "cost_usd": 0.5})
    add(EventKind.APPROVED, {"gate": "spec", "task_id": None})
    add(EventKind.AGENT_FINISHED, {"role": "tech-lead", "task_id": None, "output": PLAN, "cost_usd": 0.5})
    add(EventKind.APPROVED, {"gate": "plan", "task_id": None})
    UiLog(project / "events.db").append(fid, {"type": "notify", "feature_id": fid, "text": "hello"})
    Links(project / "links.json").touch("web:1", fid, False)
    return store


def main(out: Path) -> None:
    repo = Path("C:/fixture-repo")
    project = project_dir(repo)
    project.mkdir(parents=True)
    fid = "f1ae0001"
    feature(project, fid)
    graph = Graph(project / "memory.db", repo)
    graph.feature(fid, "Fixture", "add X")
    r = graph.remember(Who("developer", chat="web:1"), "API limit is 10 per second",
                       "decision", [fid], "decided")  # fmt: skip
    assert r.startswith("remembered"), r
    (project / "sessions.json").write_text("{}", encoding="utf-8")
    (project / "repo.txt").write_text(str(repo.resolve()), encoding="utf-8")
    (project / "memory").mkdir()
    (project / "memory" / "MEMORY.md").write_text("# notes\n", encoding="utf-8")
    (project / "stray.txt").write_text("not a project file", encoding="utf-8")
    (out / "settings.json").write_bytes(b'{\r\n  "developer": {"model": "haiku", "effort": null}\r\n}\r\n')
    (out / "telegram.json").write_text(json.dumps({"token": "t0k3n", "on": True, "allowed": [1], "reports": True}), encoding="utf-8")
    (out / "inbox.token").write_text("secret", encoding="utf-8")
    (out / "claude" / "projects").mkdir(parents=True)
    (out / "claude" / ".credentials.json").write_text('{"fake": true}', encoding="utf-8")
    (out / "claude" / "projects" / "t.jsonl").write_text("{}\n", encoding="utf-8")

    # the inbox: its mail store (a mail, and the state it keeps) and its mock mailbox
    store = _Store(out / "inbox.db")
    mail = Mail("m1", "t1", "Quote", "Minh <minh@x.example>", "2026-11-15T02:03:04Z", "Hello", "to: me@x.example")
    store.add([mail], "2026-11-15T03:00:00Z", False)
    store.done("m1", "a quote", True, "story")
    store.set("cursor", "c-1")
    store.set("digest_day", "2026-11-15")
    store.set("digest_since", "2026-11-15T01:00:00Z")
    store.set("cost_usd", "0.25")
    MockSource(out / "inbox-mock").seed(datetime(2026, 11, 15, tzinfo=UTC))

    # the company server: one user's workspace, `cwd/` kept empty
    mine = out / "users" / "alice" / "projects" / "web"
    (mine / "cwd").mkdir(parents=True)
    feature(mine, "a11ce001")
    (mine / "repo.txt").write_text("web", encoding="utf-8")
    (mine / "stray.txt").write_text("not a project file", encoding="utf-8")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
