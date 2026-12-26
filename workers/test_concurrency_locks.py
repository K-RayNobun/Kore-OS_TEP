#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Concurrency check for TaskFlowEngine (flaw m9).

Two processes hammer the same tasks file through the engine API; with the
inter-process lock every created task must survive. Runs fully in a temp dir.
Exit 0 = pass.
"""
import multiprocessing as mp
import os
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "workers"))


def worker_create(sandbox: str, count: int, q) -> None:
    os.environ["KORE_ROOT"] = sandbox
    # The engine resolves KORE_ROOT at import time; a fresh import per process.
    import importlib
    import task_flow_engine
    importlib.reload(task_flow_engine)
    from task_flow_engine import TaskFlowEngine
    engine = TaskFlowEngine()
    ids = []
    for i in range(count):
        t = engine.create_task(f"Tâche concurrente {i} du processus {os.getpid()}", priorite="normale")
        ids.append(t["id"])
    q.put(ids)


def main() -> int:
    sandbox = tempfile.mkdtemp(prefix="kore-lock-test-")
    os.environ["KORE_ROOT"] = sandbox
    from task_flow_engine import TaskFlowEngine

    engine = TaskFlowEngine()
    q = mp.get_context("fork").Queue()
    procs = [mp.get_context("fork").Process(target=worker_create, args=(sandbox, 10, q)) for _ in range(4)]
    for p in procs:
        p.start()
    expected = []
    for _ in procs:
        expected.extend(q.get(timeout=60))
    for p in procs:
        p.join(60)

    actual = {t["id"] for t in engine.list_tasks()}
    lost = [i for i in expected if i not in actual]
    print(f"created={len(expected)} persisted={len(actual & set(expected))} lost={len(lost)}")
    if lost or len(actual) != len(expected):
        print("CONCURRENCY CHECK: FAILED — lost updates between processes")
        return 1
    print("CONCURRENCY CHECK: PASSED — no lost update across 4 processes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
