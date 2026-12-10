"""Checkpoint comparison support for the DirtyBirds pipeline.

``Model Lineup`` rebuilds a pipeline once per checkpoint for the existing
Audition sampler. It uses the sampler's established Cycler overlay label, so
turning on Text Overlay in Audition burns each model name into its own image.
"""

from .._pipe_type import PIPE_INPUT, PIPE_TYPE
from ..loader import BAKED_VAE, DirtyBirdsLoader
import folder_paths


class DirtyBirdsModelLineup:
    """Rebuild a DirtyBirds pipe for each selected checkpoint.

    The source pipe is normally the output of Production Setup.  Re-running
    that loader is important: each checkpoint gets conditioning encoded by its
    own CLIP and a latent made for its own model, rather than reusing tensors
    from the first checkpoint.
    """

    MAX_CHECKPOINTS = 6

    @classmethod
    def INPUT_TYPES(cls):
        checkpoints = ["None", *folder_paths.get_filename_list("checkpoints")]
        return {
            "required": {
                "db_pipe": (PIPE_INPUT,),
                "checkpoint_count": (
                    "INT", {"default": 2, "min": 1, "max": cls.MAX_CHECKPOINTS, "step": 1}
                ),
                "checkpoint_1": (checkpoints,),
                "checkpoint_2": (checkpoints,),
                "checkpoint_3": (checkpoints,),
                "checkpoint_4": (checkpoints,),
                "checkpoint_5": (checkpoints,),
                "checkpoint_6": (checkpoints,),
            }
        }

    RETURN_TYPES = (PIPE_TYPE,)
    RETURN_NAMES = ("db_pipe",)
    # ``build`` returns one pipe per selected checkpoint. Declare that exactly
    # as Prompt Builder does for Cycler lines, so Audition receives a flat list
    # of dictionaries instead of a single list nested inside its pipe input.
    OUTPUT_IS_LIST = (True,)
    FUNCTION = "build"
    CATEGORY = "DirtyBirds"

    @staticmethod
    def _pipe_from_loader(result):
        """Accept the normal ComfyUI result envelope and plain test results."""
        if isinstance(result, dict):
            return result["result"][0]
        return result[0]

    def build(self, db_pipe, checkpoint_count, **kwargs):
        if db_pipe is None:
            raise ValueError(
                "Model Lineup needs a pipe from Production Setup. Connect its db_pipe output."
            )

        names = [
            kwargs.get(f"checkpoint_{index}")
            for index in range(1, int(checkpoint_count) + 1)
        ]
        names = [name for name in names if name and name != "None"]
        if not names:
            raise ValueError("Choose at least one checkpoint in Model Lineup.")

        settings = db_pipe.get("loader_settings") or {}
        workflow = settings.get("db_workflow", "Text2Image")
        dimension = settings.get("db_dimension") or (
            f"{settings.get('empty_latent_width', 1024)}x"
            f"{settings.get('empty_latent_height', 1024)}"
        )
        # Each lineup choice supersedes any selection carried by the source pipe.
        source_pipe = dict(db_pipe)
        source_pipe.pop("db_lineup_checkpoint", None)
        loader_kwargs = {
            "dimension": dimension,
            "batch_size": int(settings.get("batch_size", 1) or 1),
            "seed": int(db_pipe.get("seed", 0) or 0),
            "denoise": float(db_pipe.get("denoise", 1.0) or 1.0),
            "seed_mode": "fixed",
            "clip_skip": int(settings.get("clip_skip", 1) or 1),
            "vae_name": settings.get("vae_name") or BAKED_VAE,
            "lora_stack": settings.get("lora_stack") or [],
            "pos_embedding": settings.get("db_pos_embedding", ""),
            "neg_embedding": settings.get("db_neg_embedding", ""),
            "db_pipe": source_pipe,
        }

        rebuilt = []
        for name in names:
            pipe = self._pipe_from_loader(
                DirtyBirdsLoader().process(workflow, name, **loader_kwargs)
            )
            # This is used only as a label in The Audition's existing optional
            # text-overlay mode.  It also makes the ordered picker entries
            # self-describing without affecting either prompt.
            pipe["cycler_line"] = name
            # A downstream Production Setup must retain this lineup selection.
            pipe["db_lineup_checkpoint"] = name
            rebuilt.append(pipe)
        return (rebuilt,)


NODE_CLASS_MAPPINGS = {"DirtyBirdsModelLineup": DirtyBirdsModelLineup}
NODE_DISPLAY_NAME_MAPPINGS = {"DirtyBirdsModelLineup": "🎭 Model Lineup"}
