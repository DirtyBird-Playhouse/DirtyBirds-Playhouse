"""Regression guards for queuing immediately after choosing a LoRA."""

from pathlib import Path


SOURCE = (
    Path(__file__).resolve().parents[1] / "web" / "jsdirtybirds.js"
).read_text(encoding="utf-8")


def _body(start_marker, end_marker):
    start = SOURCE.index(start_marker)
    end = SOURCE.index(end_marker, start)
    return SOURCE[start:end]


def test_picker_persists_selection_before_waiting_for_optional_metadata():
    body = _body("async function addLora(name)", "function renderLoras()")
    assert body.index("loras.push({ name, strength: 1, clip_strength: 1, active: true });") < body.index("saveLoras();") < body.index("await fetchJSON(")


def test_lora_manager_event_persists_selection_before_metadata_fanout():
    body = _body("node._dbApplyLoras = async", "panel.append(")
    assert body.index("saveLoras();") < body.index("await Promise.all(")


def test_library_delivery_uses_its_graph_id_as_well_as_its_node_id():
    listener = _body('function findNodeForGraph(', 'api.addEventListener("dirtybirds_set_embedding"')
    assert "String(graph.id) === targetGraphId" in listener
    assert "findNodeForGraph(detail?.node_id, detail?.graph_id)" in listener
