"""Earlier name of `naavik.config_files.address` (kept so imports of it keep
working): importing this module gives that module itself, so a change made
through either name is seen through the other."""

import sys

from naavik.config_files import address

sys.modules[__name__] = address
