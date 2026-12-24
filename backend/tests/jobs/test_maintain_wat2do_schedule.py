from jobs import maintain_wat2do


def test_the_watchdog_is_never_a_background_job():
    [watchdog] = [p for p in maintain_wat2do.launch_agent_payloads() if "watchdog" in p["Label"]]
    assert watchdog["ProcessType"] == "Standard"
