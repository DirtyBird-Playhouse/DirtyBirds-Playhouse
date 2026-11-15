"""Wireless frontend remote for the existing nodes' seed actions."""


class DirtyBirdsSeed:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}}

    RETURN_TYPES = ()
    FUNCTION = "noop"
    CATEGORY = "DirtyBirds"
    DESCRIPTION = (
        "Wireless seed remote for Generation Setup and Prompt Builder in the same graph. "
        "Fixed creates each node's own new fixed seed; Random enables each node's "
        "existing random mode; Last recalls each node's own last used seed. No wires needed."
    )

    def noop(self):
        return ()


NODE_CLASS_MAPPINGS = {"DirtyBirdsSeed": DirtyBirdsSeed}
NODE_DISPLAY_NAME_MAPPINGS = {"DirtyBirdsSeed": "🎲 Lucky Charm"}
