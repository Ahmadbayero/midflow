import os

file_path = '/Users/ahmadsalih/Desktop/Ai/SelectionTool/packages/ai/agents/workflow_spec_compiler.py'

def read_file(path):
    with open(path, 'r') as f:
        return f.read()

def write_file(path, content):
    with open(path, 'w') as f:
        f.write(content)

content = read_file(file_path)

# Pattern of the bad block to remove
# It seems to span multiple lines with blank lines in between in the previous output
# Let's try to identify it by the comment line and remove lines until the next 'if'
lines = content.split('\n')
new_lines = []
skip = False
for i, line in enumerate(lines):
    if '# Force single item for blend (aggregation) and use first prompt' in line:
        skip = True
        # verify it's the bad block: check if it's indented and not inside an if
        # actually, just removing these blocks is safe because we want to re-add them properly
        continue
    
    if skip:
        # We skip until we see the 'if style_tool_cfg' or 'if tool_cfg' line
        if line.strip().startswith('if style_tool_cfg.name == "image.gen.blend_images_batch":') or \
           line.strip().startswith('if tool_cfg.name == "image.gen.blend_images_batch":'):
            skip = False
            new_lines.append(line)
        # also stop skipping if we hit EOF (safety)
        elif i == len(lines) - 1:
            pass 
        else:
            # Continue skipping the injected logic lines
            pass
    else:
        new_lines.append(line)

cleaned_content = '\n'.join(new_lines)
write_file(file_path, cleaned_content)
print("Cleaned up file.")
