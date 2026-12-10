"""Local ComfyUI settings and directory-only browsing for DirtyBirds user data."""

import os
from urllib.parse import urlsplit

from aiohttp import web
from server import PromptServer

from .utils.paths import USER_FOLDER_NAMES, set_user_folder, user_folder, user_files_dir


def _require_local_browser(request):
    local = {"localhost", "127.0.0.1", "::1"}
    host = urlsplit("//" + request.host).hostname
    origin = request.headers.get("Origin")
    if (
        request.remote not in local
        or host not in local
        or (origin and urlsplit(origin).netloc.lower() != request.host.lower())
        or any(header in request.headers for header in ("Forwarded", "X-Forwarded-For", "X-Forwarded-Host"))
    ):
        raise web.HTTPForbidden(text="Open ComfyUI on localhost to manage its user folders.")


def _folder_values():
    return {
        key: {
            "path": user_folder(key),
            "default": os.path.join(user_files_dir(), name),
        }
        for key, name in USER_FOLDER_NAMES.items()
    }


def _local_path(path):
    if not isinstance(path, str) or not os.path.isabs(path) or path.startswith(("\\\\", "//")):
        raise ValueError("Choose an absolute path on the ComfyUI machine.")
    return os.path.normpath(path)


def _directory_listing(path):
    path = _local_path(path)
    with os.scandir(path) as entries:
        dirs = []
        for entry in entries:
            try:
                if entry.is_dir():
                    dirs.append({"name": entry.name, "path": entry.path})
            except OSError:
                continue
    return {
        "path": path,
        "parent": os.path.dirname(path),
        "dirs": sorted(dirs, key=lambda item: item["name"].casefold()),
    }


@PromptServer.instance.routes.get("/dirtybirds/user-folders")
async def api_user_folders(request):
    _require_local_browser(request)
    query = request.rel_url.query
    if "browse" not in query:
        return web.json_response(_folder_values())
    try:
        path = query["browse"]
        if not path:
            key = query.get("key")
            if key not in USER_FOLDER_NAMES:
                raise ValueError("Unknown DirtyBirds folder.")
            path = _local_path(user_folder(key))
            while not os.path.isdir(path) and os.path.dirname(path) != path:
                path = os.path.dirname(path)
        return web.json_response(_directory_listing(path))
    except (OSError, ValueError) as error:
        return web.json_response({"error": str(error)}, status=400)


@PromptServer.instance.routes.post("/dirtybirds/user-folders")
async def api_set_user_folder(request):
    _require_local_browser(request)
    try:
        if request.content_type != "application/json":
            raise ValueError("Expected JSON folder settings.")
        data = await request.json()
        if not isinstance(data, dict) or "path" not in data:
            raise ValueError("Expected a folder path or null to reset.")
        key, path = data.get("key"), data["path"]
        if not isinstance(key, str):
            raise ValueError("Unknown DirtyBirds folder.")
        set_user_folder(key, None if path is None else _local_path(path))
        return web.json_response(_folder_values())
    except (OSError, ValueError) as error:
        return web.json_response({"error": str(error)}, status=400)
