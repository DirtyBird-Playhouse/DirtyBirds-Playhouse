"""Exercise gateway routing without importing or contacting ComfyUI."""
import ast
import asyncio
import json
from pathlib import Path
from types import SimpleNamespace


def test_gateway_routes_generation_and_cache():
    path = Path(__file__).parents[1] / 'nodes/prompt_enhance/__init__.py'
    tree = ast.parse(path.read_text(encoding='utf-8'))
    names = {'DirtyBirdsPromptEnhance', 'api_prompt_enhance_generate'}
    body = []
    for item in tree.body:
        if isinstance(item, (ast.ClassDef, ast.AsyncFunctionDef)) and item.name in names:
            item.decorator_list = []
            body.append(item)
    calls = []
    endpoints = {'LM Studio': 'http://localhost:1234/v1', 'DirtyBirds Local LM': 'http://127.0.0.1:8765/v1'}
    def resolve(endpoint):
        calls.append(('model', endpoint))
        return 'test-model'
    def chat(endpoint, payload):
        calls.append(('chat', endpoint, payload))
        return dict(content='enhanced', reasoning='', finish_reason='stop')
    scope = dict(BACKEND_LABEL='LM Studio', GATEWAYS=endpoints, asyncio=asyncio,
        PIPE_INPUT='PIPE_LINE,DIRTYBIRDS_PIPE', PIPE_TYPE='PIPE_LINE',
        _load_system_prompt=lambda _: ('system', ''), _resolve_lmstudio_model=resolve,
        _chat_completion=chat, _clean_completion=lambda x:x, _split_pos_neg=lambda x:(x,''),
        logger=SimpleNamespace(info=lambda *a:None, warning=lambda *a:None),
        web=SimpleNamespace(json_response=lambda data, **kw:data))
    exec(compile(ast.Module(body=body, type_ignores=[]), str(path), 'exec'), scope)
    cls = scope['DirtyBirdsPromptEnhance']
    assert cls.INPUT_TYPES()['required']['gateway'] == (
        list(endpoints), {'default': 'LM Studio'}
    )
    assert 'gateway' not in cls.INPUT_TYPES()['optional']
    for gateway, endpoint in endpoints.items():
        result = cls().generate(text_in='source', gateway=gateway)
        assert result['result'][0] == 'enhanced'
        assert calls[-2] == ('model', endpoint)
        assert calls[-1][1] == endpoint
        assert calls[-1][2]['model'] == 'test-model'
        if gateway == 'DirtyBirds Local LM':
            assert calls[-1][2]['reasoning_effort'] == 'none'
            assert calls[-1][2]['chat_template_kwargs'] == {'enable_thinking': False}
        else:
            assert 'reasoning_effort' not in calls[-1][2]
    cls().generate(text_in='source', instruction='system')
    assert calls[-1][2]['messages'][1]['content'] == 'source'
    pipe = {'loader_settings': {'positive': 'script prompt', 'negative': 'avoid'}}
    assert cls.INPUT_TYPES()['optional']['db_pipe'] == ('PIPE_LINE,DIRTYBIRDS_PIPE',)
    pipe['images'] = object()
    enhanced = cls().generate(db_pipe=pipe)['result'][1]
    assert enhanced['loader_settings'] == {'positive': 'enhanced', 'negative': 'avoid'}
    assert enhanced['images'] is pipe['images']
    assert pipe['loader_settings']['positive'] == 'script prompt'
    assert calls[-1][2]['messages'][1]['content'] == 'script prompt'
    cls().generate(db_pipe=pipe, text_in='explicit text')
    assert calls[-1][2]['messages'][1]['content'] == 'explicit text'
    assert cls().generate(enabled=False, db_pipe=pipe)['result'][0] == 'script prompt'
    assert cls.IS_CHANGED(db_pipe=pipe) != cls.IS_CHANGED(db_pipe={'loader_settings': {'positive': 'changed'}})
    cls().generate(text_in='source', instruction='custom instruction')
    assert calls[-1][2]['messages'][1]['content'] == 'custom instruction\n\nCurrent prompt to enhance:\nsource'
    calls.clear()
    cls().generate(text_in='source', model='qwen3.5-captioning')
    assert calls == [('chat', endpoints['LM Studio'], {
        'model': 'qwen3.5-captioning',
        'messages': [{'role': 'system', 'content': 'system'}, {'role': 'user', 'content': 'source'}],
        'temperature': 0.7,
        'stream': False,
    })]
    cls().generate(text_in='old workflow')
    assert calls[-1][1] == endpoints['LM Studio']
    assert cls.IS_CHANGED(gateway='LM Studio') != cls.IS_CHANGED(gateway='DirtyBirds Local LM')
    previous = len(calls)
    assert cls().generate(enabled=False, text_in='source', gateway='DirtyBirds Local LM')['result'][0] == 'source'
    assert len(calls) == previous
    class Request:
        async def json(self):
            return dict(text_in='manual source', gateway='DirtyBirds Local LM', model='qwen3.5-captioning')
    result = asyncio.run(scope['api_prompt_enhance_generate'](Request()))
    assert result['positive'] == 'enhanced'
    assert calls[-1][1] == endpoints['DirtyBirds Local LM']
    assert calls[-1][2]['model'] == 'qwen3.5-captioning'
    assert calls[-1][2]['reasoning_effort'] == 'none'
    assert 'max_tokens' not in calls[-1][2]
    def failed_load(*args):
        raise RuntimeError('HTTP 400: llama-server exited during load.')
    scope['_chat_completion'] = failed_load
    failed = cls().generate(text_in='original prompt', model='test-model', gateway='DirtyBirds Local LM')
    message = failed['ui']['db_prompt_enhance_response'][0]
    assert 'received the request' in message
    assert "'test-model'" in message
    assert 'is DirtyBirds Local LM' not in message
    assert failed['result'][0] == 'original prompt'
