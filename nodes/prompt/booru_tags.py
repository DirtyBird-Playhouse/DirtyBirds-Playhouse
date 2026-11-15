"""Convert AIBooru post records into scene-oriented prompt tags."""

import re


# General and character tags describe what is depicted.  The other AIBooru
# categories identify the post, its creator, or its provenance rather than the
# scene and are deliberately never sent to Prompt Builder.
_SCENE_TAG_FIELDS = ("tag_string_general", "tag_string_character")

_NON_SCENE_TAGS = frozenset(
    {
        "safe",
        "questionable",
        "explicit",
        "sensitive",
        "highres",
        "lowres",
        "absurdres",
        "bad_id",
        "commentary",
        "translated",
        "check_out",
    }
)
_NON_SCENE_PREFIXES = ("score:", "uploader:")


def _is_scene_tag(tag):
    normalized = tag.lower().replace(" ", "_")
    return (
        normalized not in _NON_SCENE_TAGS
        and not normalized.startswith(_NON_SCENE_PREFIXES)
    )


def tags_from_aibooru_post(data):
    """Return deduplicated, scene-oriented tags from an AIBooru post record.

    Older or incomplete responses can contain only ``tag_string``.  Filter that
    unclassified fallback too, so ratings and common post metadata cannot leak
    into a generated prompt.
    """
    seen = set()
    tags = []
    fields = _SCENE_TAG_FIELDS
    if not any(data.get(field) for field in fields):
        fields = ("tag_string",)

    for field in fields:
        for tag in str(data.get(field) or "").split():
            if tag and _is_scene_tag(tag) and tag not in seen:
                seen.add(tag)
                tags.append(tag)
    return tags
