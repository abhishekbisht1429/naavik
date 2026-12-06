"""Downloads that need workstation approval before a named copy can be planned."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING

from naavik.launcher.errors import HpcError
from naavik.launcher.names import hash_value

if TYPE_CHECKING:
    from naavik.launcher.compile.compiler import TaskRequirement
    from naavik.launcher.config.schema import DatasetCopy


@dataclass(frozen=True)
class WorkstationDownload:
    dataset: str
    copy: DatasetCopy
    requirement: TaskRequirement
    entry: dict

    @property
    def description(self) -> str:
        size = self.requirement.requirement.get("size_hint")
        size_text = f"{size} bytes estimated" if size is not None else "size unknown"
        return (f"Download {self.dataset} ({self.requirement.requirement['name']}) into "
                f"{self.requirement.location} ({size_text})")


class WorkstationDownloadsRequired(HpcError):
    def __init__(self, downloads, sha, manifest, repository, profile):
        self.downloads = tuple(downloads)
        self.sha, self.manifest, self.repository, self.profile = sha, manifest, repository, profile
        self.would_do = tuple(item.description for item in self.downloads)
        self.identity = hash_value({
            "sha": sha, "host": profile.name,
            "downloads": [asdict(item) for item in self.downloads],
        })
        super().__init__("Review and fetch the missing workstation datasets before launching", self.would_do)
