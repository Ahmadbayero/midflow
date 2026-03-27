import re
import os

file_path = '/Users/ahmadsalih/Desktop/Ai/SelectionTool/packages/ai/agents/workflow_spec_compiler.py'

def read_file(path):
    with open(path, 'r') as f:
        return f.read()

def write_file(path, content):
    with open(path, 'w') as f:
        f.write(content)

content = read_file(file_path)

# 1. Define the new logic block
# We use a function to generate it with correct indentation and variable names
def get_blend_logic(indent, params_var, cfg_var):
    logic = f"""
{indent}# If the UI has set a per-step blend_images_* flag in required_parameters
{indent}# (e.g. key="blend_images_<step_id>" with value "true"), normalize this
{indent}# into an explicit blend_images_batch tool.
{indent}try:
{indent}    blend_flag_found = False
{indent}    # Check top-level params
{indent}    for k, v in list({params_var}.items()):
{indent}        if isinstance(k, str) and k.startswith("blend_images_"):
{indent}            if str(v).strip().lower() in {{"true", "1", "yes", "y"}}:
{indent}                blend_flag_found = True
{indent}                {params_var}.pop(k, None)
{indent}            break
{indent}    
{indent}    # Check options dict (often where frontend puts it)
{indent}    if not blend_flag_found and "options" in {params_var}:
{indent}        opts = {params_var}["options"]
{indent}        if isinstance(opts, dict):
{indent}            for k, v in list(opts.items()):
{indent}                if isinstance(k, str) and k.startswith("blend_images_"):
{indent}                    if str(v).strip().lower() in {{"true", "1", "yes", "y"}}:
{indent}                        blend_flag_found = True
{indent}                        opts.pop(k, None)
{indent}                    break

{indent}    if blend_flag_found:
{indent}        {cfg_var} = WorkflowToolConfig(
{indent}            name="image.gen.blend_images_batch",
{indent}            params={{}},
{indent}        )
{indent}except Exception:
{indent}    pass
"""
    return logic.strip("\n") # Remove leading newline to fit replacement

# 2. Replace existing logic in Case 0 (lines ~208)
# It uses style_params and style_tool_cfg.
case0_regex = re.compile(r"""(\s+)try:
\s+for k, v in list\(style_params\.items\(\)\):
\s+if isinstance\(k, str\) and k\.startswith\("blend_images_"\):
.+?
\s+style_params\.pop\(k, None\)
\s+break
\s+except Exception:
\s+# best-effort only; fall back to default behavior on failure
\s+pass""", re.DOTALL)

# We replace it with our new logic
new_case0_logic = get_blend_logic("        ", "style_params", "style_tool_cfg")
content = case0_regex.sub(new_case0_logic, content, count=1)

# 3. Replace existing logic in Case 2 (lines ~1488)
# It uses tool_params and tool_cfg.
case2_regex = re.compile(r"""(\s+)try:
\s+for k, v in list\(tool_params\.items\(\)\):
\s+if isinstance\(k, str\) and k\.startswith\("blend_images_"\):
.+?
\s+tool_params\.pop\(k, None\)
\s+break
\s+except Exception:
\s+# best-effort only; fall back to default behavior on failure
\s+pass""", re.DOTALL)

new_case2_logic = get_blend_logic("        ", "tool_params", "tool_cfg")
content = case2_regex.sub(new_case2_logic, content, count=1)

# 4. Inject logic into Case 0b (style_params, style_tool_cfg)
# Look for: style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})
# followed by: style_params.setdefault("provider_id", ...
# We insert BEFORE setdefault.
# Note: Case 0 also matches this pattern if we aren't careful, but we already updated Case 0.
# Case 0b has indentation of 8 spaces.
# Case 0b context:
# style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})
#
# style_params.setdefault("provider_id", f"${{step.{style_step.id}.provider_id}}")

# We want to target occurrences that DON'T have the try/except block yet.
# We can use a lookahead to ensure we don't insert if "try:" follows closely.

# However, regex lookahead for multiline is tricky.
# Instead, I'll find the specific location for Case 0b.
# Case 0b is inside "if (has_generate and has_style and has_video_generate ...)"
# I can't easily locate that with simple regex.

# Alternative: Replace the known unique context lines for Case 0b.
case0b_context = """        style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})

        style_params.setdefault("provider_id", f"${{step.{style_step.id}.provider_id}}")"""

# Only replace if we haven't already inserted the logic (simple check)
if case0b_context in content:
    # We want to insert the logic between the two lines
    replacement = """        style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})

""" + new_case0_logic + """

        style_params.setdefault("provider_id", f"${{step.{style_step.id}.provider_id}}")"""
    content = content.replace(case0b_context, replacement)


# 5. Inject logic into Case 2b and Case 1 (style_params, style_tool_cfg)
# Context:
# style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})
# if "provider_id" not in style_params:

case2b_1_context = """        style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})
        if "provider_id" not in style_params:"""

if case2b_1_context in content:
    replacement = """        style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})

""" + new_case0_logic + """

        if "provider_id" not in style_params:"""
    # This context appears in BOTH Case 2b and Case 1. replace() will replace ALL occurrences, which is what we want!
    content = content.replace(case2b_1_context, replacement)


# 6. Ensure blend uses only 1 item and 1 prompt.
# We search for: if style_tool_cfg.name == "image.gen.blend_images_batch":
# And inject logic to truncate items.
# This appears in multiple places (Case 0, 0b, 2b, 1, 2)
# We can use a regex to match the start of the block and insert our check.

blend_block_start = r"""(\s+)if (?:style_tool_cfg|tool_cfg)\.name == "image\.gen\.blend_images_batch":
\s+if "items" not in (?:style_params|tool_params):"""

# We want to insert our truncation logic BEFORE "if "items" not in ..."
# Wait, "items" might already be populated by previous steps or defaults.
# The best place is right after checking the tool name.

def blend_truncation_logic(indent, params_var):
    return f"""{indent}    # Force single item for blend (aggregation) and use first prompt
{indent}    _items = {params_var}.get("items", [])
{indent}    if _items and len(_items) > 1:
{indent}        # Keep only the first item if multiple exist
{indent}        {params_var}["items"] = [_items[0]]
"""

# We need to apply this to all occurrences.
# We can iterate over matches.

def replace_blend_block(match):
    full_match = match.group(0)
    indent = match.group(1)
    # determine params var name based on match
    if "style_params" in full_match:
        params_var = "style_params"
    else:
        params_var = "tool_params"
    
    # We insert the logic after the first line
    lines = full_match.split("\n")
    # lines[0] is the if statement
    # Insert new logic
    new_lines = [lines[0]]
    new_lines.append(blend_truncation_logic(indent, params_var).rstrip())
    new_lines.extend(lines[1:])
    return "\n".join(new_lines)

# Apply to all occurrences
content = re.sub(blend_block_start, replace_blend_block, content)

write_file(file_path, content)
print("Successfully updated workflow_spec_compiler.py")
