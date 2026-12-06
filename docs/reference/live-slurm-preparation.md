# Live Slurm preparation smoke test

[← Docs](../README.md)

Use an authenticated SSH Slurm profile and a writable scratch directory
visible from both the login node and compute nodes. The fixture uses the
profile's CPU partition, account, and common shell commands. It needs a
Python interpreter on the login node and Python's venv module on the
compute nodes.

Run from the repository checkout, substituting the name of the host
profile and the scratch path.

~~~bash
NAAVIK_SMOKE_SLURM_HOST=bigred200 \
NAAVIK_SMOKE_SLURM_SCRATCH=/scratch/my-user \
python -m pytest -s -q src/tests/launcher/test_live_slurm_preparation.py
~~~

Set the optional NAAVIK_SMOKE_SLURM_TIMEOUT environment variable to give
each wait more time in the queue. The default is 300 seconds.

The fixture allocates up to one CPU and 1 GiB per job, with a five-minute
walltime. It builds an empty Python environment and prepares a tiny
sentinel file. It covers three outcomes.

- After a successful compute build, the login step runs with the built
  interpreter and releases the held consumer.
- A build that records a failure causes the login step to cancel its
  held consumer.
- Cancelling the build before it writes a record causes the login step
  to stop and cancel its held consumer.

Each case prints its temporary directory on the cluster. The test asks
its jobs to stop on exit and leaves the logs there for inspection.
