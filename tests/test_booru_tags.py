"""Regression coverage for Prompt Builder's AIBooru tag selection."""

import importlib.util
from pathlib import Path


MODULE_PATH = Path(__file__).resolve().parents[1] / "nodes" / "prompt" / "booru_tags.py"
SPEC = importlib.util.spec_from_file_location("dirtybirds_booru_tags", MODULE_PATH)
booru_tags = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(booru_tags)


def test_keeps_only_scene_categories_and_discards_post_metadata():
    post = {
        "tag_string_general": "1girl blue_hair score:5 highres",
        "tag_string_character": "original_character",
        "tag_string_copyright": "some_franchise",
        "tag_string_artist": "artist_name",
        "tag_string_meta": "safe commentary translated uploader:someone bad_id",
    }

    assert booru_tags.tags_from_aibooru_post(post) == [
        "1girl",
        "blue_hair",
        "original_character",
    ]


def test_unclassified_fallback_filters_known_ratings_scores_and_metadata():
    post = {
        "tag_string": (
            "portrait safe questionable explicit score:5 highres lowres commentary "
            "translated check_out uploader:name bad_id"
        )
    }

    assert booru_tags.tags_from_aibooru_post(post) == ["portrait"]


def test_preserves_scene_tag_order_and_deduplicates_across_categories():
    post = {
        "tag_string_general": "portrait blue_hair",
        "tag_string_character": "blue_hair original_character",
    }

    assert booru_tags.tags_from_aibooru_post(post) == [
        "portrait",
        "blue_hair",
        "original_character",
    ]
