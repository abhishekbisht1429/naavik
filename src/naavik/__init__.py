# A deprecated key in a configuration is shown to whoever runs naavik
# (Python would hide it as a DeprecationWarning); before anything warns.
from .util import show_config_deprecations as _show_config_deprecations

_show_config_deprecations()

# Importing the public component package registers built-in components.
from . import components
