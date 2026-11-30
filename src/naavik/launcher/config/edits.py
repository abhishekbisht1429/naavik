"""Earlier name of `naavik.config_files.edits` (kept so imports of it keep
working): importing this module gives that module itself, so a change made
through either name is seen through the other."""

import sys

from naavik.config_files import edits

sys.modules[__name__] = edits
