"""What reading a config file raises."""

from __future__ import annotations


class ConfigFileError(ValueError):
    """A configuration file, or a file it includes, cannot be used."""
