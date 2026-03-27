import os
import sys

# Mock the function
def _rewrite_error_message_for_uploads(raw_msg: str, default_msg: str) -> str:
    """Detect missing local static or storage-backed uploads and rewrite message."""
    try:
        if not raw_msg:
            return default_msg
        lm = raw_msg.lower()
        print(f"[Materializer] _rewrite_error_message_for_uploads checking: {lm[:200]}...")
        
        static_root = os.getenv("STATIC_ROOT", "/static") or ""

        # Heuristics for missing-file style errors
        missing_phrases = (
            "no such file or directory",
            "file not found",
            "does not exist",
            "cannot identify image file",
            "cannot open",
            "failed to open",
            "could not read image",
            "cannot read image",
        )
        has_missing = any(p in lm for p in missing_phrases)

        # Paths that indicate this is about our uploads/static tree or Supabase storage
        has_static_path = "/static/" in raw_msg or "static://" in raw_msg or (
            isinstance(static_root, str) and static_root and static_root in raw_msg
        )
        has_storage_path = "/storage/v1/" in raw_msg or "storage/v1/object" in raw_msg

        if has_missing and (has_static_path or has_storage_path):
            return (
                "Some of your uploaded files could not be loaded from storage. "
                "This usually means uploads are not ready yet or the page is out of date. "
                "Please reload the page to refresh your uploads and then try running this step again."
            )
    except Exception:
        return default_msg
    return default_msg

# Test case 1: The error from the logs (assuming raw_msg is just the errno part)
err1 = "[Errno 2] No such file or directory: '/static/uploads/dc202488-3b70-4310-ace2-3c2a027bff3d.png'"
print(f"Test 1 input: {err1}")
print(f"Test 1 output: {_rewrite_error_message_for_uploads(err1, err1)}")

# Test case 2: The error with the prefix (in case raw_msg has it)
err2 = "Error executing tool image.gen.blend_images_batch: [Errno 2] No such file or directory: '/static/uploads/dc202488-3b70-4310-ace2-3c2a027bff3d.png'"
print(f"Test 2 input: {err2}")
print(f"Test 2 output: {_rewrite_error_message_for_uploads(err2, err2)}")
