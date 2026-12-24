"""
Node service for managing nodes as Markdown files in Git repositories.
Implements the unified model where nodes, tasks, and files are all the same thing.
"""
import logging
import os
import re
import yaml
import aiofiles
from typing import List, Dict, Optional, Any, Tuple
from datetime import datetime
import uuid
import shutil

from app.models import Project
from app.services.git_service import GitService
from app.services.project_paths import resolve_in_project

logger = logging.getLogger(__name__)


# Shown to the user when a new file would replace an existing one (#236)
FILE_EXISTS_MESSAGE = 'A file with that name already exists'


class NodeService:
    """Service for managing nodes as Markdown files with YAML front matter."""
    
    def __init__(self, project: Project):
        self.project = project
        self.git_service = GitService(project)
        self.project_path = self.git_service.repo_path

    def _abs(self, *parts: str) -> str:
        """Absolute path for project-relative parts; raises PathOutsideProjectError if it leaves the project."""
        return resolve_in_project(self.project_path, *parts)
    
    @staticmethod
    def generate_id() -> str:
        """Generate a unique node ID."""
        return f"node-{int(datetime.now().timestamp())}-{uuid.uuid4().hex[:9]}"
    
    @staticmethod
    def sanitize_filename(name: str) -> str:
        """Sanitize a filename by removing invalid characters."""
        # Remove or replace invalid characters
        sanitized = re.sub(r'[<>:"/\\|?*]', '-', name).strip()
        # Remove multiple consecutive dashes
        sanitized = re.sub(r'-+', '-', sanitized)
        return sanitized
    
    async def parse_markdown_with_frontmatter(self, content: str, source: Optional[str] = None) -> Tuple[Dict[str, Any], str]:
        """Parse Markdown content with YAML front matter.

        Front matter that is invalid YAML, or valid YAML but not `key: value` fields
        (a list, a bare value), is ignored: no metadata, and the whole file is the content.
        """
        match = re.match(r'^---\n(.*?)\n---\n(.*)$', content, re.DOTALL)
        if match:
            try:
                metadata = yaml.safe_load(match.group(1)) or {}
                if not isinstance(metadata, dict):
                    logger.warning(
                        "Ignored front matter in %s: expected key: value fields, got a %s",
                        source or "a page", type(metadata).__name__,
                    )
                    return {}, content
                # Normalize position keys: accept quoted or coerced keys and ensure numeric values
                try:
                    pos = metadata.get('position')
                    if isinstance(pos, dict):
                        normalized: Dict[str, Any] = {}
                        keys = list(pos.keys())
                        x_key = next((k for k in keys if str(k).lower() == 'x'), None)
                        y_key = next((k for k in keys if str(k).lower() == 'y'), None)
                        # Sometimes YAML 1.1 may coerce 'y' into True; capture that if present
                        if y_key is None and True in pos:
                            y_key = True  # type: ignore
                        if x_key is not None:
                            xv = pos.get(x_key)
                            try:
                                xv_num = float(xv) if isinstance(xv, str) else xv
                            except Exception:
                                xv_num = xv
                            normalized['x'] = xv_num
                        if y_key is not None:
                            yv = pos.get(y_key)
                            try:
                                yv_num = float(yv) if isinstance(yv, str) else yv
                            except Exception:
                                yv_num = yv
                            normalized['y'] = yv_num
                        # Preserve any additional custom keys
                        for k in keys:
                            kl = str(k).lower()
                            if kl not in ('x', 'y') and k is not True:
                                normalized[k] = pos.get(k)
                        metadata['position'] = normalized
                except Exception:
                    pass
                return metadata, match.group(2)
            except yaml.YAMLError:
                # Invalid YAML, return empty metadata
                return {}, content
        return {}, content
    
    async def stringify_markdown_with_frontmatter(self, metadata: Dict[str, Any], content: str) -> str:
        """Convert metadata and content back to Markdown with YAML front matter."""
        # Prefer YAML 1.2-friendly dumping to avoid quoting simple keys like 'y'
        yaml_str = yaml.dump(metadata, default_flow_style=False, allow_unicode=True, sort_keys=False)
        return f"---\n{yaml_str}---\n{content}"
    
    async def read_node(self, path: str) -> Optional[Dict[str, Any]]:
        """Read a node from a file path."""
        full_path = self._abs(path)
        
        if not os.path.exists(full_path):
            # Fallback: attempt to resolve common mismatches (case, spaces vs hyphens/underscores)
            try:
                dir_rel = os.path.dirname(path)
                base = os.path.basename(path)
                dir_abs = self._abs(dir_rel)
                if os.path.isdir(dir_abs):
                    name_no_ext, req_ext = os.path.splitext(base)
                    def normalize_name(n: str) -> str:
                        s, _ext = os.path.splitext(n)
                        s = s.lower().replace(' ', '-').replace('_', '-')
                        s = re.sub(r'-+', '-', s)
                        return f"{s}{_ext.lower()}"
                    requested_norm = normalize_name(base)
                    for entry in os.listdir(dir_abs):
                        cand_norm = normalize_name(entry)
                        if cand_norm == requested_norm:
                            # Found a canonical match; update pointers
                            canon_name = entry
                            full_path = os.path.join(dir_abs, canon_name)
                            path = os.path.join(dir_rel, canon_name).replace('\\', '/')
                            break
            except Exception:
                pass
            # If still not found, bail out
            if not os.path.exists(full_path):
                return None
        
        is_directory = os.path.isdir(full_path)
        name = os.path.basename(path)
        is_markdown = name.endswith('.md')
        
        # Default metadata
        metadata = {
            'id': self.generate_id(),
            'title': name.replace('.md', '') if is_markdown else name,
            'type': 'folder' if is_directory else 'file',
            'created': datetime.now().isoformat(),
            'modified': datetime.now().isoformat()
        }
        
        content = None
        
        if is_markdown and not is_directory:
            # Read Markdown file with front matter
            try:
                async with aiofiles.open(full_path, 'r', encoding='utf-8') as f:
                    file_content = await f.read()
                parsed_metadata, parsed_content = await self.parse_markdown_with_frontmatter(file_content, source=path)
                metadata.update(parsed_metadata)
                content = parsed_content
            except Exception:
                pass
        elif not is_directory:
            # Check for .metadata.md file for non-Markdown files
            metadata_path = f"{full_path}.metadata.md"
            if os.path.exists(metadata_path):
                try:
                    async with aiofiles.open(metadata_path, 'r', encoding='utf-8') as f:
                        metadata_content = await f.read()
                    parsed_metadata, _ = await self.parse_markdown_with_frontmatter(metadata_content, source=f"{path}.metadata.md")
                    metadata.update(parsed_metadata)
                except Exception:
                    pass
        
        # Build hard links (directory structure)
        parent = os.path.dirname(path) if path and '/' in path else None
        children = []
        
        if is_directory:
            try:
                for item in os.listdir(full_path):
                    child_path = os.path.join(path, item).replace('\\', '/')
                    children.append(child_path)
            except Exception:
                pass
        
        task = metadata.get('task')
        return {
            'path': path,
            'name': name,
            'isDirectory': is_directory,
            'isMarkdown': is_markdown,
            'metadata': metadata,
            'content': content,
            'hardLinks': {
                'parent': parent,
                'children': children
            },
            # Preserve raw metadata.links; softLinks will be normalized where nodes are aggregated
            'softLinks': metadata.get('links', []),
            'hasTask': isinstance(task, dict),
            'taskStatus': task.get('status') if isinstance(task, dict) else None
        }
    
    async def create_node(self, parent_path: str, name: str, node_type: str, 
                         initial_metadata: Optional[Dict[str, Any]] = None, 
                         initial_content: Optional[str] = None,
                         raw: bool = False) -> Dict[str, Any]:
        """Create a new node (Markdown file).

        When raw=True, write the provided content directly without YAML front matter.
        """
        sanitized_name = self.sanitize_filename(name)
        filename = sanitized_name if sanitized_name.endswith('.md') else f"{sanitized_name}.md"
        
        if parent_path:
            path = os.path.join(parent_path, filename).replace('\\', '/')
            full_path = self._abs(parent_path, filename)
        else:
            path = filename
            full_path = self._abs(filename)
        
        # Ensure parent directory exists
        parent_dir = os.path.dirname(full_path)
        if parent_dir:
            os.makedirs(parent_dir, exist_ok=True)
        
        if os.path.exists(full_path):
            raise FileExistsError(FILE_EXISTS_MESSAGE)

        if raw:
            # Write raw content without front matter
            raw_content = initial_content or ''
            async with aiofiles.open(full_path, 'w', encoding='utf-8') as f:
                await f.write(raw_content)

            # Commit to Git
            await self.git_service.add_and_commit([path], f"Created raw file: {sanitized_name}")
        else:
            # Create metadata
            metadata = {
                'id': self.generate_id(),
                'title': sanitized_name.replace('.md', ''),
                'type': node_type,
                'created': datetime.now().isoformat(),
                'modified': datetime.now().isoformat()
            }
            
            if initial_metadata:
                metadata.update(initial_metadata)
            
            # Create content
            content = initial_content or f"# {metadata['title']}\n\n"
            
            # Write file with front matter
            file_content = await self.stringify_markdown_with_frontmatter(metadata, content)
            async with aiofiles.open(full_path, 'w', encoding='utf-8') as f:
                await f.write(file_content)
            
            # Commit to Git
            await self.git_service.add_and_commit([path], f"Created node: {metadata['title']}")
        
        # Return the created node
        return await self.read_node(path)
    
    async def update_node(self, path: str, metadata_updates: Optional[Dict[str, Any]] = None, 
                         content: Optional[str] = None) -> Dict[str, Any]:
        """Update a node's metadata and/or content."""
        node = await self.read_node(path)
        if not node:
            raise FileNotFoundError(f"Node not found: {path}")
        
        full_path = self._abs(path)
        
        # Update metadata
        updated_metadata = node['metadata'].copy()
        if metadata_updates:
            updated_metadata.update(metadata_updates)
        updated_metadata['modified'] = datetime.now().isoformat()
        
        # Handle content
        updated_content = content if content is not None else node.get('content', '')
        
        if node['isMarkdown'] and updated_content is not None:
            # Update Markdown file
            file_content = await self.stringify_markdown_with_frontmatter(updated_metadata, updated_content)
            async with aiofiles.open(full_path, 'w', encoding='utf-8') as f:
                await f.write(file_content)
            
            # Commit changes
            await self.git_service.add_and_commit([path], f"Updated node: {updated_metadata['title']}")
        else:
            # Update metadata file for non-Markdown files
            metadata_path = f"{path}.metadata.md"
            full_metadata_path = f"{full_path}.metadata.md"
            
            metadata_content = await self.stringify_markdown_with_frontmatter(updated_metadata, '')
            async with aiofiles.open(full_metadata_path, 'w', encoding='utf-8') as f:
                await f.write(metadata_content)
            
            # Commit changes
            await self.git_service.add_and_commit([metadata_path], f"Updated metadata for: {updated_metadata['title']}")
        
        # Return updated node
        return await self.read_node(path)
    
    async def read_raw(self, path: str) -> str:
        """Return a file's text exactly as stored, front matter included."""
        full_path = self._abs(path)
        if not os.path.isfile(full_path):
            raise FileNotFoundError(f"File not found: {path}")
        # newline='' keeps CRLF line endings as they are on disk
        async with aiofiles.open(full_path, 'r', encoding='utf-8', newline='') as f:
            return await f.read()

    async def write_raw(self, path: str, content: str) -> None:
        """Replace a file's text verbatim (no front matter merge) and commit it.

        Written to a temp file and renamed so a failed write never leaves a half-written page.
        """
        full_path = self._abs(path)
        if not os.path.isfile(full_path):
            raise FileNotFoundError(f"File not found: {path}")
        tmp_path = f"{full_path}.{uuid.uuid4().hex}.tmp"
        try:
            async with aiofiles.open(tmp_path, 'w', encoding='utf-8', newline='') as f:
                await f.write(content)
            os.replace(tmp_path, full_path)
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        await self.git_service.add_and_commit([path], f"Updated file: {os.path.basename(path)}")

    async def delete_node(self, path: str) -> None:
        """Delete a node (file or directory)."""
        full_path = self._abs(path)
        
        if not os.path.exists(full_path):
            raise FileNotFoundError(f"Node not found: {path}")
        
        # Before deleting, remove soft links pointing to this node from all other nodes
        try:
            node_to_delete = await self.read_node(path)
            target_id = node_to_delete['metadata'].get('id') if node_to_delete else None
            # Build a removal set including id and path variants
            norm_path = str(path or '').replace('\\', '/')
            with_md = norm_path if norm_path.endswith('.md') else f"{norm_path}.md"
            without_md = norm_path[:-3] if norm_path.endswith('.md') else norm_path
            remove_values = {v for v in [target_id, norm_path, with_md, without_md] if v}

            if remove_values:
                all_nodes = await self.list_nodes()
                for other in all_nodes:
                    if other.get('path') == path:
                        continue
                    raw_links = other.get('metadata', {}).get('links', []) or []
                    if not isinstance(raw_links, list):
                        continue
                    def should_keep(val: Any) -> bool:
                        try:
                            s = str(val or '')
                            if not s:
                                return False
                            if s in remove_values:
                                return False
                            s_norm = s.replace('\\', '/')
                            if s_norm in remove_values:
                                return False
                            s_with_md = s_norm if s_norm.endswith('.md') else f"{s_norm}.md"
                            if s_with_md in remove_values:
                                return False
                            s_without_md = s_norm[:-3] if s_norm.endswith('.md') else s_norm
                            if s_without_md in remove_values:
                                return False
                            return True
                        except Exception:
                            return True
                    cleaned_links = [v for v in raw_links if should_keep(v)]
                    if len(cleaned_links) != len(raw_links):
                        await self.update_node(other['path'], {'links': cleaned_links})
        except Exception:
            # Don't block deletion if cleanup fails
            pass
        
        files_to_remove = [path]
        
        # Check for metadata file
        metadata_path = f"{path}.metadata.md"
        full_metadata_path = f"{full_path}.metadata.md"
        if os.path.exists(full_metadata_path):
            files_to_remove.append(metadata_path)
        
        # Delete from filesystem
        if os.path.isdir(full_path):
            shutil.rmtree(full_path)
        else:
            os.remove(full_path)
        
        # Delete metadata file if it exists
        if os.path.exists(full_metadata_path):
            os.remove(full_metadata_path)
        
        # Commit deletion
        await self.git_service.remove_and_commit(files_to_remove, f"Deleted node: {os.path.basename(path)}")
    
    async def create_soft_link(self, source_path: str, target_path: str) -> None:
        """Create a bidirectional soft link between two nodes."""
        source_node = await self.read_node(source_path)
        target_node = await self.read_node(target_path)
        
        if not source_node or not target_node:
            raise FileNotFoundError("Source or target node not found")
        
        source_id = source_node['metadata']['id']
        target_id = target_node['metadata']['id']
        
        # Add link from source to target
        source_links = source_node['metadata'].get('links', [])
        if target_id not in source_links:
            source_links.append(target_id)
            await self.update_node(source_path, {'links': source_links})
        
        # Add link from target to source
        target_links = target_node['metadata'].get('links', [])
        if source_id not in target_links:
            target_links.append(source_id)
            await self.update_node(target_path, {'links': target_links})
    
    async def remove_soft_link(self, source_path: str, target_id: str) -> None:
        """Remove a bidirectional soft link between two nodes."""
        source_node = await self.read_node(source_path)
        if not source_node:
            raise FileNotFoundError("Source node not found")
        
        source_id = source_node['metadata']['id']
        
        # Remove link from source to target
        source_links = source_node['metadata'].get('links', [])
        if target_id in source_links:
            source_links.remove(target_id)
            await self.update_node(source_path, {'links': source_links})
        
        # Find and remove link from target to source
        # We need to find the target node by ID to get its path
        all_nodes = await self.list_nodes()
        target_node = None
        for node in all_nodes:
            if node['metadata']['id'] == target_id:
                target_node = node
                break
        
        if target_node:
            target_links = target_node['metadata'].get('links', [])
            if source_id in target_links:
                target_links.remove(source_id)
                await self.update_node(target_node['path'], {'links': target_links})
    
    async def list_nodes(self, directory: Optional[str] = None, exclude_templates: bool = True) -> List[Dict[str, Any]]:
        """List all nodes in a directory (or entire project)."""
        # If no directory specified, default to the canonical "nodes" folder so we don't
        # crawl the entire git repository (.git, templates, etc.)
        if directory is None:
            directory = "nodes"

        nodes: List[Dict[str, Any]] = []
        start_path = self._abs(directory)
        
        for root, dirs, files in os.walk(start_path):
            # Prune directories we never want to enter ( hidden folders like .git )
            dirs[:] = [d for d in dirs if not d.startswith('.') and d != '.git']
            
            # Calculate relative path from project root
            rel_root = os.path.relpath(root, self.project_path).replace('\\', '/')
            if rel_root == '.':
                rel_root = ''
            
            # Skip templates directory if requested
            if exclude_templates and 'templates' in rel_root.split('/'):
                continue
            
            # Add directories as nodes
            for dir_name in dirs:
                if dir_name.startswith('.'):  # Skip hidden directories
                    continue
                # Skip templates directory at root level
                if exclude_templates and rel_root == '' and dir_name == 'templates':
                    continue
                dir_path = os.path.join(rel_root, dir_name).replace('\\', '/') if rel_root else dir_name
                node = await self.read_node(dir_path)
                if node:
                    nodes.append(node)
            
            # Add files as nodes
            for file_name in files:
                if file_name.startswith('.'):  # Skip hidden files
                    continue
                file_path = os.path.join(rel_root, file_name).replace('\\', '/') if rel_root else file_name
                # Skip metadata files (they're handled with their main files)
                if file_path.endswith('.metadata.md'):
                    continue
                node = await self.read_node(file_path)
                if node:
                    nodes.append(node)

        # Normalize softLinks: allow entries to be either node IDs or repository-relative paths
        try:
            # Build path->id index
            path_to_id = {}
            id_set = set()
            for n in nodes:
                nid = str(n.get('metadata', {}).get('id') or '')
                if nid:
                    id_set.add(nid)
                p = str(n.get('path') or '').replace('\\', '/')
                if p:
                    path_to_id[p] = nid
            for n in nodes:
                raw = n.get('metadata', {}).get('links', []) or []
                resolved: List[str] = []
                for entry in raw if isinstance(raw, list) else []:
                    try:
                        s = str(entry or '')
                        if not s:
                            continue
                        if s in id_set:
                            if s not in resolved:
                                resolved.append(s)
                            continue
                        norm = s.replace('\\', '/')
                        with_md = norm if norm.endswith('.md') else f"{norm}.md"
                        tid = path_to_id.get(norm) or path_to_id.get(with_md)
                        if tid and tid not in resolved:
                            resolved.append(tid)
                    except Exception:
                        continue
                n['softLinks'] = resolved
        except Exception:
            # On any failure, leave softLinks as-is
            pass

        return nodes
    
    async def list_templates(self) -> List[Dict[str, Any]]:
        """List the project's node templates: templates/nodes/, then older ones directly in templates/."""
        templates = []
        seen = set()
        for folder in ('templates/nodes', 'templates'):
            templates_dir = self._abs(folder)
            if not os.path.isdir(templates_dir):
                continue
            for filename in sorted(os.listdir(templates_dir)):
                if not filename.endswith('.md') or filename in seen:
                    continue
                template = await self.read_node(f"{folder}/{filename}")
                if template:
                    seen.add(filename)
                    # A template without front matter is named after its file
                    template['metadata'].setdefault('title', filename[:-len('.md')])
                    templates.append(template)
        
        return templates
    
    def find_node_template(self, template_name: str) -> str:
        """Project-relative path of a node template, preferring templates/nodes/ over templates/."""
        candidates = [f"templates/nodes/{template_name}.md", f"templates/{template_name}.md"]
        for candidate in candidates:
            if os.path.isfile(self._abs(candidate)):
                return candidate
        raise FileNotFoundError(f"Template not found: {template_name}")
    
    async def save_as_template(self, node_path: str, template_name: str) -> Dict[str, Any]:
        """Save a node as a template."""
        # Read the source node
        node = await self.read_node(node_path)
        if not node:
            raise FileNotFoundError(f"Node not found: {node_path}")
        
        if node['isDirectory']:
            raise ValueError("Cannot save a directory as a template")
        
        # Prepare template metadata (exclude position, links, and task states)
        template_metadata = node['metadata'].copy()
        template_metadata['title'] = template_name
        template_metadata['created'] = datetime.now().isoformat()
        template_metadata['modified'] = datetime.now().isoformat()
        
        # Remove fields that shouldn't be in templates
        template_metadata.pop('id', None)
        template_metadata.pop('position', None)
        template_metadata['links'] = []  # Clear soft links
        
        # Reset task state if present
        if 'task' in template_metadata:
            template_metadata['task'] = {
                'status': 'todo',
                'priority': template_metadata['task'].get('priority', 'medium'),
                'assignee': None,
                'dueDate': None,
                'completedDate': None,
                'description': template_metadata['task'].get('description', '')
            }
        
        # Create template
        templates_dir = self._abs('templates', 'nodes')
        os.makedirs(templates_dir, exist_ok=True)
        
        sanitized_name = self.sanitize_filename(template_name)
        template_filename = sanitized_name if sanitized_name.endswith('.md') else f"{sanitized_name}.md"
        template_path = f"templates/nodes/{template_filename}"
        full_template_path = os.path.join(templates_dir, template_filename)
        if os.path.exists(full_template_path):
            raise FileExistsError(FILE_EXISTS_MESSAGE)
        
        # Write template file
        content = node.get('content', '')
        file_content = await self.stringify_markdown_with_frontmatter(template_metadata, content)
        async with aiofiles.open(full_template_path, 'w', encoding='utf-8') as f:
            await f.write(file_content)
        
        # Commit to Git
        await self.git_service.add_and_commit([template_path], f'Created template: {template_name}')
        
        # Return the created template
        return await self.read_node(template_path)
    
    async def create_node_from_template(self, parent_path: str, name: str, template_path: str,
                                       initial_metadata: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Create a new node from a template."""
        # Read the template
        template = await self.read_node(template_path)
        if not template:
            raise FileNotFoundError(f"Template not found: {template_path}")
        
        # Prepare metadata from template
        metadata = template['metadata'].copy()
        metadata['id'] = self.generate_id()
        metadata['title'] = name
        metadata['created'] = datetime.now().isoformat()
        metadata['modified'] = datetime.now().isoformat()
        
        # Apply any initial metadata overrides
        if initial_metadata:
            metadata.update(initial_metadata)
        
        # Get content from template and replace placeholders
        content = template.get('content', '')
        content = content.replace('{title}', name)
        content = content.replace('{description}', str(metadata.get('description') or ''))
        
        # Create the node
        sanitized_name = self.sanitize_filename(name)
        filename = sanitized_name if sanitized_name.endswith('.md') else f"{sanitized_name}.md"
        
        if parent_path:
            path = os.path.join(parent_path, filename).replace('\\', '/')
            full_path = self._abs(parent_path, filename)
        else:
            path = os.path.join('nodes', filename).replace('\\', '/')
            full_path = self._abs('nodes', filename)
        
        if os.path.exists(full_path):
            raise FileExistsError(FILE_EXISTS_MESSAGE)
        
        # Ensure parent directory exists
        parent_dir = os.path.dirname(full_path)
        if parent_dir:
            os.makedirs(parent_dir, exist_ok=True)
        
        # Write file
        file_content = await self.stringify_markdown_with_frontmatter(metadata, content)
        async with aiofiles.open(full_path, 'w', encoding='utf-8') as f:
            await f.write(file_content)
        
        # Commit to Git
        await self.git_service.add_and_commit([path], f"Created node from template: {metadata['title']}")
        
        # Return the created node
        return await self.read_node(path)
    
    async def delete_template(self, template_name: str) -> None:
        """Delete a template."""
        await self.delete_node(self.find_node_template(template_name))
    
    async def create_folder(self, parent_path: str, folder_name: str) -> Dict[str, Any]:
        """Create a new folder."""
        sanitized_name = self.sanitize_filename(folder_name)
        
        if parent_path:
            folder_path = os.path.join(parent_path, sanitized_name).replace('\\', '/')
            full_path = self._abs(parent_path, sanitized_name)
        else:
            folder_path = sanitized_name
            full_path = self._abs(sanitized_name)
        
        # Create the directory
        os.makedirs(full_path, exist_ok=True)
        
        # Create a .gitkeep file to ensure the folder is tracked by Git
        gitkeep_path = os.path.join(full_path, '.gitkeep')
        with open(gitkeep_path, 'w') as f:
            f.write('')
        
        # Commit to Git
        gitkeep_relative = os.path.join(folder_path, '.gitkeep').replace('\\', '/')
        await self.git_service.add_and_commit([gitkeep_relative], f"Created folder: {folder_name}")
        
        # Return the folder node
        return await self.read_node(folder_path) 