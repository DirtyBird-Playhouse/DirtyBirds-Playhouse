"""Isolated tests: no application imports or user wildcard files."""
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("join_engine", Path(__file__).parents[1] / "nodes/prompt/utils/wildcard_engine.py")
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)


def test_join_all_blank_combinations():
    import itertools
    for present in itertools.product((False, True), repeat=5):
        wd = {str(i): [str(i) if on else "   "] for i, on in enumerate(present)}
        template = "[[join:" + "|".join("__%s__" % i for i in range(5)) + "]]"
        assert engine.process(template, 0, wd) == ", ".join(str(i) for i, on in enumerate(present) if on)


def test_join_optional_categories_and_individual_use():
    wd = {"view": ["{1::rear view|3::}"], "light": ["soft lighting"]}
    for seed in range(100):
        single = engine.process("__view__", seed, wd)
        assert single in ("", "rear view")
        result = engine.process("[[join:__view__|__light__]]", seed, wd)
        assert result == (single + ", " if single else "") + "soft lighting"


def test_join_preserves_internal_commas_and_existing_templates():
    wd = {"a": ["warm light, soft shadows"], "b": [""]}
    assert engine.process("[[join:__a__|__b__]]", 0, wd) == "warm light, soft shadows"
    assert engine.process("__a__, __b__", 0, wd) == "warm light, soft shadows, "
    assert engine.process("[[join:__unknown__|__b__]]", 0, wd) == "__unknown__"


def test_join_inside_full_and_variable_reference():
    wd = {"full": ["[[join:__a__|__b__]]"], "a": ["{1::front|1::rear}"], "b": [""]}
    assert engine.process("__full__", 0, wd) in ("front", "rear")
    assert engine.process("[[x=sharp]][[join:[[x]]|__b__]]", 0, wd) == "sharp"
