"""Run the prompt-only chain without importing ComfyUI or accessing user files."""
import ast
from pathlib import Path
from types import SimpleNamespace
import unittest


ROOT = Path(__file__).resolve().parents[1]


def load_class(module, name, **stubs):
    tree = ast.parse((ROOT / 'nodes' / module / '__init__.py').read_text(encoding='utf-8-sig'))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == name)
    scope = dict(PIPE_TYPE='PIPE_LINE', PIPE_INPUT='PIPE_LINE,DIRTYBIRDS_PIPE',
                 PICK_TIMEOUT=30, UPSCALE_OFF='off', FACE_RESTORE_OFF='off',
                 SHARPEN_OFF='off', DEFAULT_PROMPTS_FILE='unused.txt')
    scope.update(stubs)
    exec(compile(ast.Module(body=[cls], type_ignores=[]), '<isolated node>', 'exec'), scope)
    return scope[name]


class PromptOnlyArchiveTests(unittest.TestCase):
    def test_empty_pick_and_timeout_carry_prompt_through_finish_to_archive(self):
        image = SimpleNamespace(shape=(1, 16, 24, 3))
        sampler = load_class('sampler', 'DirtyBirdsSampler',
            lock_comparison_inputs=lambda pipes, lines: pipes,
            collate_spatial_batch=lambda parts, **kw: parts[0],
            save_preview=lambda *a, **kw: [{}], PICKER_PREVIEW_MAX_EDGE=1024,
            should_bypass_picker=lambda *a: False,
            uuid=SimpleNamespace(uuid4=lambda: 'synthetic-token'))
        sampler._sample_one = lambda *a: ({'samples': 'generated'}, 'generated', image)
        finish = load_class('finish', 'DirtyBirdsFinish', SHARPEN_DEFAULT=0.15)
        archive = load_class('saveprompt', 'DirtyBirdsSavePrompt',
            folder_paths=SimpleNamespace(get_output_directory=lambda: 'unused'),
            generation_summary=lambda pipe: {}, summary_line=lambda summary: '')
        original = {'images': 'input image must not be saved', 'samples': 'input latent',
                    'loader_settings': {'positive': 'a moonlit garden', 'negative': 'blur'}}
        for selection in ([], None, [-1, 9]):
            def pick(token, payload, timeout):
                self.assertEqual(payload['db_prompts_md'], ['a moonlit garden', 'blur'])
                return selection
            sampler.sample.__globals__['_wait_for_pick'] = pick
            result = sampler().sample([original], ['euler'], ['normal'], [1], [1.0])
            pipe, selected_image = result['result']
            self.assertIsNone(selected_image)
            self.assertNotIn('images', pipe)
            self.assertNotIn('samples', pipe)
            self.assertEqual(pipe['db_sampler_settings']['steps'], 1)
            pipe, finished_image = finish().finish(db_pipe=pipe)
            self.assertIsNone(finished_image)
            ui = archive().save(pipe=pipe)['ui']
            self.assertEqual(ui['db_prompts_md'], ['a moonlit garden', 'blur'])
            self.assertEqual(ui['db_saved_images'], [])
            self.assertEqual(original['images'], 'input image must not be saved')

    def test_archive_accepts_direct_prompt_pipe_and_empty_image_batch(self):
        archive = load_class('saveprompt', 'DirtyBirdsSavePrompt',
            folder_paths=SimpleNamespace(get_output_directory=lambda: 'unused'),
            generation_summary=lambda pipe: {}, summary_line=lambda summary: '')
        for images in (None, []):
            ui = archive().save(pipe={'images': images,
                'loader_settings': {'positive': 'script prompt'}})['ui']
            self.assertEqual(ui['db_prompts_md'], ['script prompt', ''])
            self.assertEqual(ui['db_saved_images'], [])


if __name__ == '__main__':
    unittest.main()
