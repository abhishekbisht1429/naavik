"""Read-only suggestions derived from the data a mission actually plans."""

from __future__ import annotations

import posixpath
from dataclasses import dataclass
from itertools import combinations

from naavik.config_files.address import Address
from naavik.launcher.config.schema import Profile, Resources


@dataclass(frozen=True)
class LegacyDelivery:
    source: str
    address: Address
    destination: str
    host_entry: dict
    recipe: dict | None = None
    review: str | None = None


def placement(location: str, resources: Resources | None) -> tuple[str | dict, str | None]:
    if location == "login":
        return "login_node", None
    if (resources is None or None in (resources.walltime, resources.cpus, resources.memory)
            or resources.scheduler_options or not isinstance(resources.gpus, int)):
        return "compute_node", "Review the allocation. The legacy scheduler options or limits need a manual match."
    return {"compute_node": {key: getattr(resources, key) for key in ("walltime", "cpus", "memory", "gpus")}}, None


def preview(entries: list[LegacyDelivery], profile: Profile, recipes, source_file: str) -> dict | None:
    """Preview one selected mission on one host. Suggestions never write files."""
    from naavik.launcher.compile.data import shown_location     # data imports this module

    warnings = []
    if profile.data is not None:
        warnings.append("The default dataset_delivery rule applies to other requirements too. "
                        "Review other missions before removing it.")
    prefixes = sorted({posixpath.normpath(source) for source, _ in profile.path_map})
    for first, second in combinations(prefixes, 2):
        if posixpath.commonpath((first, second)) in (first, second):
            warnings.append(f"Overlapping local_to_host_paths prefixes {first} and {second}. "
                            "The preview uses the longest match.")
    rows = []
    for index, entry in enumerate(entries):
        if entry in entries[:index]:
            continue
        conflicts = [other for other in entries if other != entry and (
            (other.source == entry.source and other.host_entry != entry.host_entry)
            or (other.address == entry.address and other.source != entry.source)
        )]
        review = entry.review
        if conflicts:
            review = "This name or field resolves to multiple deliveries. Choose separate dataset names or resolve the definitions."
        if entry.source in profile.datasets:
            review = f"Host dataset {entry.source} already exists. Compare its delivery or choose another name."
        if entry.recipe and entry.source in recipes:
            review = f"Project recipe {entry.source} already exists. Compare the command and inputs before migrating."
        rows.append({
            "address": entry.address.describe(),
            # A cache copy's key is worked out at launch: shown as `<content key>`.
            "old_destination": shown_location(entry.destination),
            "new_destination": None if review else shown_location(entry.destination),
            "session_value": "${dataset:" + entry.source + "}",
            "datasets": {entry.source: entry.host_entry} if entry.host_entry else {},
            "dataset_preparations": {entry.source: entry.recipe} if entry.recipe else {},
            "review": review,
        })
    if not rows and not warnings:
        return None
    return {"host": profile.name, "data_sources_file": source_file, "deliveries": rows, "warnings": warnings}
