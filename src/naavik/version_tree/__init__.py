"""Version history: named contents recorded as versions, for anything in
naavik that keeps a record of how something changed.

A `VersionTree` belongs to one user of this module (its `kind`, such as
``session-configs``) and one `subject` (what is recorded, such as a
checkout folder). It records contents -- bytes under a relative path,
None for "removed" -- and nothing else: it never reads or writes outside
its own store, and knows nothing of what the contents mean.

The history is linear. Undoing, redoing and restoring record the contents
they bring back as a new version that names what it undoes, redoes or
restores (`steps` reads those names back), so nothing recorded is lost.
Each version says what it is `about` (by default, the paths it wrote; a
user may name what a change was made for instead), and undo follows the
versions about a name. A version recorded from contents found as they are
-- changed by something that did not record them -- is an
`OUTSIDE_CHANGE`, about the paths it changed; undoing stops at one. A
path's first recording is `FIRST_RECORDED`, about nothing: what it was
before is not known, so there is nothing to undo there.

One concern per module: `values` (what is recorded and given back),
`store` (`VersionStore`, the one seam to how versions are kept), `tree`
(`VersionTree`, every rule above, written once on a store) and
`git_store` (`GitVersionStore`, the store naavik uses). Every store passes
the same conformance suite, so another could replace Git without a user of
this module changing: no Git type, command or ID format is in its interface.
"""

from naavik.version_tree.git_store import TIDY_EVERY, GitVersionStore, subject_key
from naavik.version_tree.store import VersionStore
from naavik.version_tree.tree import VersionTree
from naavik.version_tree.values import (
    FIRST_RECORDED,
    OUTSIDE_CHANGE,
    FileChange,
    Move,
    Step,
    Steps,
    UnknownVersion,
    Version,
    VersionFacts,
    VersionTreeError,
    VersionTreeUnavailable,
)

__all__ = ["FIRST_RECORDED", "FileChange", "GitVersionStore", "Move", "OUTSIDE_CHANGE", "Step", "Steps", "TIDY_EVERY",
           "UnknownVersion", "Version", "VersionFacts", "VersionStore", "VersionTree", "VersionTreeError",
           "VersionTreeUnavailable", "subject_key"]
