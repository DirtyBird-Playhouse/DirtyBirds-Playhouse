"""Keep prompt comparisons on identical noise and starting image dimensions."""


def lock_comparison_inputs(pipes, cycler_lines):
    if len(pipes) < 2 or not any(str(line or "").strip() for line in cycler_lines):
        return pipes
    reference = pipes[0]
    result = []
    for pipe in pipes:
        item = dict(pipe)
        item["seed"] = reference.get("seed")
        # Include masks and batch indices with the starting latent, so image
        # comparisons also receive exactly the same starting conditions.
        item["samples"] = dict(reference["samples"])
        settings = dict(pipe.get("loader_settings") or {})
        for key in ("empty_latent_width", "empty_latent_height", "batch_size", "db_dimension"):
            if key in (reference.get("loader_settings") or {}):
                settings[key] = reference["loader_settings"][key]
        item["loader_settings"] = settings
        result.append(item)
    return result
