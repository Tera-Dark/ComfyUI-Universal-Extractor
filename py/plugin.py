import importlib
import os
import sys


PLUGIN_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PLUGIN_DIR not in sys.path:
    sys.path.insert(0, PLUGIN_DIR)


def load_node_classes():
    module = importlib.import_module(".nodes.extractor_node", package=__package__)
    snapshot_module = importlib.import_module(".nodes.prompt_snapshot", package=__package__)
    return {
        "UniversalJsonSegmentRandomizer": module.UniversalJsonSegmentRandomizer,
        "UniversalPromptSnapshot": snapshot_module.UniversalPromptSnapshot,
    }


def register_gallery_routes():
    try:
        import server as comfy_server
    except ImportError:
        print("[Universal Extractor] ComfyUI server module not available, skipping route setup.")
        return

    prompt_server = getattr(comfy_server, "PromptServer", None)
    if not prompt_server or not getattr(prompt_server, "instance", None) or not hasattr(prompt_server.instance, "app"):
        print("[Universal Extractor] PromptServer not ready, skipping route setup.")
        return

    from .gallery.routes import register_routes

    queue = getattr(prompt_server.instance, "prompt_queue", None)
    ws_sender = getattr(prompt_server.instance, "send_sync", None)
    register_routes(
        prompt_server.instance.app,
        history_reader=getattr(queue, "get_history", None),
        ws_sender=ws_sender,
    )
