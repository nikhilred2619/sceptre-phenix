# VNC recording and playback reproduction — Phēnix #575

This isolated two-VM experiment reproduces the VNC recording and playback feature requested in [#575](https://github.com/sandialabs/sceptre-phenix/issues/575). The topology is based on the upstream helloworld example.

## Reproduction files

- `vnc-recording-topology.yaml`: rec-src and rec-dst, each 2 vCPUs and 2048 MiB RAM, on VLAN REC, with console recording banners.
- `vnc-recording-scenario.yaml`: startup app for both guests.
- `vnc-recording-viewer-role.yaml`: read-only recording permissions for the experiment.
- [Validated Linux workflow](../.github/workflows/vnc-live.yml): provisions the host, image, authenticated service and experiment, then runs the browser test.
- [Validated browser and REST test](../src/js/e2e/vnc-live-smoke.cjs): records real VNC input, verifies guest execution, tests framebuffer playback and checks viewer permissions.

The older `validate-vnc-recording.sh` is a supplemental interactive REST-only script, not the test used to establish the results below. Use the workflow and browser test for the validated reproduction.

## Reproduce

Use a disposable x86-64 Linux host with /dev/kvm, Docker Compose, at least 4 GiB available for the guests plus build overhead, and sufficient image/build disk space. Use the isolated test environment only; the demonstration Ubuntu image uses its default root login. Do not record credentials or sensitive guest data.

The exact successful run used the testing branch at commit `18525be396b3b138265ac10bb350f665a2ae0fe2`, based on feature commit `bcdbca65647bc87f480edddb7c2a5be740e64819`.

On the fork, run the **VNC live experiment** workflow on branch `test-vnc-kvm` through Actions / Run workflow. Alternatively, on a clean Linux host, execute the steps in the workflow in order from a checkout of the tested commit: prepare the shared host mounts; download the Ubuntu qcow2 using ORAS; build and start Phēnix with authentication enabled and a random signing key; import the three YAML configs; create and start experiment `vnc-demo`; install Node 24 and Playwright dependencies; create the two test accounts and tokens; run the browser script with the environment variables specified in the workflow. Use a fresh experiment for each run. The tested minimega version is 3.4.0.

The workflow generates fresh credentials and masks them. Do not reuse the test accounts in a production environment.

## What the successful run verifies

1. Both VMs report RUNNING and the guest display becomes visible.
2. Sign in to both isolated Ubuntu guests before recording.
3. Start keyboard recording on rec-src; duplicate start and active download return HTTP 409.
4. Enter a unique `touch /tmp/phenix-vnc-<random>.txt` command and list the file in the guest.
5. Stop and download the recording; confirm it contains KeyEvent entries. Query the source guest using miniccc's read-only `ls -1` to verify the exact marker path.
6. Start cross-VM playback on rec-dst through the REST API. Independently verify the same unique marker path inside rec-dst using miniccc. The guest command is not issued directly by miniccc.
7. Start and stop a framebuffer recording while typing in rec-src; download and decompress the recording.
8. Open the recording in the actual Phēnix browser player; verify visible pixels and playback end state; exercise restart and close.
9. With the restricted viewer token, verify list/download succeed and start/stop/play return HTTP 403.

## Results and evidence

- [Feature CI](https://github.com/nikhilred2619/sceptre-phenix/actions/runs/46256261145)
- [Feature E2E](https://github.com/nikhilred2619/sceptre-phenix/actions/runs/46256190972)
- [Successful real experiment](https://github.com/nikhilred2619/sceptre-phenix/actions/runs/46264783510)
- [Raw evidence artifact](https://github.com/nikhilred2619/sceptre-phenix/actions/runs/46264783510/artifacts/15311681856) (GitHub login and artifact retention apply)

Key screenshots: `01-experiment-running.png`, `03-recording-keyboard.png`, `06-playback-target.png`, `08-framebuffer-viewer.png`, `08-framebuffer-viewer-end.png`. The artifact includes the original recording files and guest proof outputs. The successful run's console log says "read-only cat" due to an outdated label; the actual verification command in the tested source is `ls -1`.

Scope: the live run exercises a single-host two-VM deployment, cross-VM keyboard replay, browser framebuffer rendering and API authorization. It does not by itself demonstrate every multi-host failure mode, lifecycle operation or security boundary. The feature's automated suites cover additional cases. The testing workflow and experiment files are separate from the feature branch.

## Cleanup

Use the workflow cleanup step to shut down the disposable Compose environment. Keep downloaded screenshots and the topology/scenario files for review; do not publish tokens, credentials or unrelated guest recordings.
