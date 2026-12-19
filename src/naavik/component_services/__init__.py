"""Component services: long-running processes that import components
packages (naavik's or a project's) and answer questions about their
components and the sessions built from them, so a project's code never runs
in the caller's process (the control room's bridge asks them, through
`naavik.components.isolated_project`).

- `questions`: the questions and their answers;
- `processes`: the caller's side, one components process per components
  package (`ComponentServices`, `services_for`);
- `python -m naavik.component_services`: a components process.
"""

from naavik.component_services.processes import (
    ComponentServices,
    ServiceFailed,
    ServiceTimeout,
    close_all,
    services_for,
)

__all__ = ["ComponentServices", "ServiceFailed", "ServiceTimeout", "close_all", "services_for"]
