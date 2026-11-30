from app.services.scoring import DEFAULT_SCORING, ScoringEvent, compute_score, event_points


def test_empty_is_zero():
    assert compute_score([]) == 0.0


def test_longer_event_scores_more():
    short = event_points(ScoringEvent("look_side", "warning", 2000), DEFAULT_SCORING)
    long = event_points(ScoringEvent("look_side", "warning", 20000), DEFAULT_SCORING)
    assert long > short > 0


def test_false_positive_ignored():
    evs = [ScoringEvent("phone_detected", "critical", 0, "false_positive")]
    assert compute_score(evs) == 0.0


def test_score_bounded_and_monotonic():
    evs = []
    prev = 0.0
    for _ in range(50):
        evs.append(ScoringEvent("multiple_faces", "critical", 5000))
        cur = compute_score(evs)
        assert cur >= prev
        prev = cur
    assert prev <= 100.0


def test_custom_weights():
    cfg = {**DEFAULT_SCORING, "weights": {**DEFAULT_SCORING["weights"], "look_up": 0.0}}
    assert compute_score([ScoringEvent("look_up", "warning", 5000)], cfg) == 0.0
