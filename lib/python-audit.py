import importlib.metadata
import json
from pathlib import Path
import re
import sys
import sysconfig
import tomllib

project = Path(sys.argv[1])
if sys.argv[2] == "--requires-python":
    data = tomllib.loads((project / "pyproject.toml").read_text(encoding="utf-8"))
    print(json.dumps({"requiresPython": data.get("project", {}).get("requires-python")}))
    sys.exit(0)

venv = Path(sys.argv[2])
declared = set()
requirements = []
complete = True
sources = []
name_pattern = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*(?=\s*(?:\[|[<>=!~;@(]|$))")


def normalize(name):
    return re.sub(r"[-_.]+", "-", name).lower()


manifest = project / "pyproject.toml"
if manifest.is_file():
    data = tomllib.loads(manifest.read_text(encoding="utf-8"))
    requirements.extend(data.get("build-system", {}).get("requires", []))
    settings = data.get("project")
    if settings is not None:
        sources.append(manifest.name)
        if settings.get("name"):
            declared.add(normalize(settings["name"]))
        requirements.extend(settings.get("dependencies", []))
        for group in settings.get("optional-dependencies", {}).values():
            requirements.extend(group)
        if set(settings.get("dynamic", [])) & {"dependencies", "optional-dependencies"}:
            complete = False
    if "poetry" in data.get("tool", {}):
        complete = False
    for group in data.get("dependency-groups", {}).values():
        requirements.extend(item for item in group if isinstance(item, str))

for file in sorted(project.glob("requirements*.txt")):
    sources.append(file.name)
    requirements.extend(
        line.strip()
        for line in file.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    )

for requirement in requirements:
    match = name_pattern.match(re.split(r"\s+#", requirement, maxsplit=1)[0].strip())
    if match:
        declared.add(normalize(match[0]))
    else:
        complete = False

# The caller starts Python with -S. Inventory the selected venv directly
# without processing .pth files or importing packages from the project.
paths = sysconfig.get_paths(vars={"base": str(venv), "platbase": str(venv)})
installed = {}
referenced = set()
for dist in importlib.metadata.distributions(path=list({paths["purelib"], paths["platlib"]})):
    name = dist.metadata.get("Name")
    if not name:
        continue
    installed[normalize(name)] = dist.version
    for requirement in dist.requires or []:
        match = name_pattern.match(requirement)
        if match:
            referenced.add(normalize(match[0]))

baseline = {"pip", "setuptools", "wheel"}
candidates = sorted(installed.keys() - declared - referenced - baseline)
print(json.dumps({
    "installed": len(installed),
    "sources": sources,
    "complete": complete and bool(sources),
    "candidates": [{"name": name, "version": installed[name]} for name in candidates],
}))
