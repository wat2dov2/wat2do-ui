from jobs import run_instagram_worker as job


def test_launch_agent_keeps_the_worker_alive_without_logs():
    payload = job.launch_agent_payload()
    assert payload["ProgramArguments"][-1] == "run"
    assert payload["KeepAlive"] is True
    assert "StartInterval" not in payload
    # A Standard agent's taps wait behind every build on a busy Mac.
    assert payload["ProcessType"] == "Interactive"
    assert payload["StandardOutPath"] == payload["StandardErrorPath"] == "/dev/null"


def test_a_worker_whose_code_changed_exits_cleanly_for_launchd_to_start_it_again(monkeypatch):
    # run_forever returns only once the checkout's code has changed.
    monkeypatch.setattr(job.instagram_worker, "run_forever", lambda: None)
    monkeypatch.setattr(job.sys, "argv", ["run_instagram_worker.py", "run"])
    assert job.main() == 0
