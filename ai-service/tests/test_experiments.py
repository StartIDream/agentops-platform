"""A/B 实验：稳定哈希分流、Welch t-test、显著性与自动晋升。"""
import random

from app.prompts.experiments import PromptExperiments


def test_stable_bucket():
    assert PromptExperiments._bucket("user-1") == PromptExperiments._bucket("user-1")
    assert PromptExperiments._bucket("user-1") != PromptExperiments._bucket("user-2")


def test_assign_and_record(client):
    tpl = client.get("/v1/prompts/templates").json()["list"][0]
    exp = client.post(
        "/v1/experiments",
        json={
            "templateId": tpl["id"],
            "variantA": 1,
            "variantB": 2,
            "sampleMin": 5,
            "name": "test-ab",
        },
    ).json()
    a1 = client.post(f"/v1/experiments/{exp['id']}/assign", json={"requestId": "u1"}).json()
    a2 = client.post(f"/v1/experiments/{exp['id']}/assign", json={"requestId": "u1"}).json()
    assert a1 == a2
    assert a1["variant"] in ("A", "B")

    assert client.post(
        f"/v1/experiments/{exp['id']}/scores", json={"variant": "A", "score": 0.5}
    ).json()["ok"]


def test_welch_ttest_and_promotion(client):
    tpl = client.get("/v1/prompts/templates").json()["list"][0]
    exp = client.post(
        "/v1/experiments",
        json={"templateId": tpl["id"], "variantA": 1, "variantB": 2, "sampleMin": 10},
    ).json()

    rng = random.Random(7)
    for i in range(30):
        client.post(
            f"/v1/experiments/{exp['id']}/scores",
            json={"variant": "A", "score": 0.60 + rng.gauss(0, 0.04), "requestId": f"a{i}"},
        )
        client.post(
            f"/v1/experiments/{exp['id']}/scores",
            json={"variant": "B", "score": 0.72 + rng.gauss(0, 0.04), "requestId": f"b{i}"},
        )
    result = client.post(
        f"/v1/experiments/{exp['id']}/evaluate", json={"autoPromote": True}
    ).json()
    assert result["n_a"] == result["n_b"] == 30
    assert result["mean_b"] > result["mean_a"]
    assert result["lift"] > 0.1
    assert result["p_value"] < 0.05
    assert result["significant"] is True
    assert result["auto_promoted"] is True
    assert client.get(f"/v1/experiments/{exp['id']}").json()["status"] == "promoted"
