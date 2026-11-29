"""Stars, tags and notes on missions, experiments and runs
(`actions.annotations`), as `naavik annotate` and `naavik annotations`
change and list them: kept on this machine, apart from the records."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter

from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.routing import FromDomain, Reported, domain_route

router = APIRouter(tags=["annotations"])


class AnnotationTarget(ApiModel):
    """A mission (`mission`), one of its experiments (`mission` and
    `experiment`), or a run (`run`)."""

    mission: str | None = None
    experiment: str | None = None
    run: str | None = None


class AnnotationsView(FromDomain):
    """What a target has (`actions.annotations.Annotations`)."""

    target: AnnotationTarget
    starred: bool
    tags: list[str]
    note: str | None
    #: When it last changed (UTC).
    changed: str | None


class AnnotationList(Reported):
    items: list[AnnotationsView]


class AnnotationChange(ApiModel):
    """One annotation set (`present`) or removed: a star (no value), a tag,
    or the target's note (its text; none to remove it)."""

    target: AnnotationTarget
    kind: Literal["star", "tag", "note"]
    value: str | None = None
    present: bool = True


@domain_route(router, "/annotations", AnnotationList)
def annotations(starred: bool = False, tag: str | None = None):
    """Every annotated mission, experiment and run, in the order each was
    first annotated; only those starred, or tagged `tag`, when asked."""
    from naavik.launcher.actions.annotations import annotated

    return AnnotationList(items=[AnnotationsView.model_validate(item) for item in annotated(starred=starred, tag=tag)])


@router.post("/annotations", response_model=AnnotationsView)
def annotate(body: AnnotationChange) -> AnnotationsView:
    """Change one annotation; what the target has now."""
    from naavik.launcher.actions.annotations import annotate as changed, target_of

    target = target_of(mission=body.target.mission, experiment=body.target.experiment, run=body.target.run)
    return AnnotationsView.model_validate(changed(target, body.kind, body.value, present=body.present))
