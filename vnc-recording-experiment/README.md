# VNC recording and playback demo (sceptre-phenix #575)

This directory is the reproducible experiment for
[sandialabs/sceptre-phenix#575](https://github.com/sandialabs/sceptre-phenix/issues/575).
It has two Ubuntu VMs on one VLAN, based on the `helloworld` topology of
[sceptre-phenix-topologies](https://github.com/sandialabs/sceptre-phenix-topologies):

| File | What it is |
|---|---|
| `vnc-recording-topology.yaml` | Topology `vnc-recording-demo`: `rec-src` (recorded) and `rec-dst` (playback target), with `vncBanner` annotations |
| `vnc-recording-scenario.yaml` | Scenario `vnc-recording-demo`: the default `startup` app for both VMs |
| `vnc-recording-viewer-role.yaml` | Role `vnc-recording-viewer`: may open consoles and list, view and download recordings, but not start, stop or play them |
| `validate-vnc-recording.sh` | REST checks of each step below, with `curl` and `jq` |

The three YAML files validate against the repository's JSON Schemas
(`schemas/topology.schema.json`, `scenario.schema.json`, `role.schema.json`).

**Status:** the experiment has not been run yet. The environment where the
feature was written has no KVM, minimega, Docker or Go module downloads, so
there are no screenshots. Follow the steps below on a Linux host with KVM to
make them.

## Requirements

- A Linux host with KVM (`ls /dev/kvm`), Docker with Compose, and 4 GiB of free
  memory for the two VMs.
- minimega **3.4.0 or later** on every node: the first release with the VNC
  recorder and player fixes of
  [minimega PR #1700](https://github.com/sandia-minimega/minimega/pull/1700).
  phenix answers `501` to a recording start on an older minimega.
- phenix built from the feature branch `feat-vnc-session-recording`.
- The `ubuntu.qc2` image of
  [sceptre-phenix-images](https://github.com/sandialabs/sceptre-phenix-images).
- `curl` and `jq` for the script.

## Setup

```shell
# 1. phenix from the feature branch, in Docker (see docker/ in the repository)
git clone https://github.com/sandialabs/sceptre-phenix.git && cd sceptre-phenix
git checkout feat-vnc-session-recording   # or: git am 0001-feat-vnc-session-recording.patch
make docker                               # builds phenix:latest with the UI
# run the image just built: set `image: phenix:latest` for the phenix service
sed -i 's#ghcr.io/sandialabs/sceptre-phenix/phenix:main#phenix:latest#' docker/docker-compose.yml
docker compose -f docker/docker-compose.yml up -d
docker exec phenix phenix mm version       # must say minimega 3.4.0 or later

# 2. the image
cd /phenix/images && oras pull ghcr.io/sandialabs/sceptre-phenix-images/ubuntu.qc2:latest

# 3. the configs (copy this directory to /phenix/topologies/vnc-recording/ first)
docker exec phenix phenix config create /phenix/topologies/vnc-recording/vnc-recording-topology.yaml
docker exec phenix phenix config create /phenix/topologies/vnc-recording/vnc-recording-scenario.yaml
docker exec phenix phenix config create /phenix/topologies/vnc-recording/vnc-recording-viewer-role.yaml
docker exec phenix phenix experiment create vnc-demo -t vnc-recording-demo -s vnc-recording-demo
docker exec phenix phenix experiment start vnc-demo

# 4. users and tokens for the REST checks
docker exec phenix phenix admin token create admin > admin.token
printf '%s\n' 'Viewer-Pa55word!' | docker exec -i phenix \
  phenix admin user create viewer --role vnc-recording-viewer --password-stdin
docker exec phenix phenix admin token create viewer > viewer.token
```

On a phenix ui without authentication, any token works and every request runs as
`global-admin`; then run the permission step with authentication on.

## Live validation

Open `http://<host>:3000/vnc?vm=vnc-demo/rec-src` and log in. Take the
screenshot named in each step.

| Step | In the UI | Expected | Screenshot |
|---|---|---|---|
| 1 | Experiments page: `vnc-demo` is started, `rec-src` and `rec-dst` run | Both VMs `RUNNING` | `01-experiment-running.png` |
| 2 | Open the console of `rec-src` | The banner `VNC RECORDING DEMO - this console may be recorded` | `02-console.png` |
| 3 | `Recordings` button (or `Actions` > `Recordings…`) > `Record keyboard` | Toast `Recording the keyboard and mouse of the rec-src VM`; red `REC` tag in the top bar; the list shows `Keyboard Recording <time>` | `03-recording-keyboard.png` |
| 4 | Log in on the VM and type `echo phenix-vnc-recording-test` then Enter | The command runs in the VM | `04-typing.png` |
| 5 | `Stop keyboard recording` | The `REC` tag goes away; the recording is `stopped` with a size | `05-stopped.png` |
| 6 | `Play` on the stopped keyboard recording, then `Play` in the dialog | The console types the command again; the panel shows `Playing vnc/rec-src/<id>.kb` with `Stop playback` | `06-playback.png` |
| 7 | `Record screen`, move a window or type for 10 s, `Stop screen recording` | A `Screen` recording, stopped | `07-screen-recording.png` |
| 8 | `View` on the screen recording | The viewer plays the 10 s on a canvas; `Pause`, `Play`, `Restart`; ends with `0:10 (end)` | `08-viewer.png` |
| 9 | `Download` on both recordings; the experiment's Files tab | Two files `rec-src_<id>.kb` and `.fb`; the Files tab lists `vnc/rec-src/<id>.kb` and `.fb` | `09-downloads.png`, `09-files-tab.png` |
| 10 | Log in as `viewer` | The panel lists, views and downloads; `Record keyboard`, `Record screen` and `Play` are greyed out and name the permission, such as `vms/vnc-recordings create` | `10-viewer-role.png` |

The UI plays a keyboard recording to the VM that it was recorded on. Playing a
recording of `rec-src` to `rec-dst` (another VM of the same experiment) is a
REST call, which the script also makes:

```shell
curl -X POST -H "X-Phenix-Auth-Token: Bearer $(cat admin.token)" \
  -d '{"recording":"<id>.kb","vm":"rec-src"}' \
  http://localhost:3000/api/v1/experiments/vnc-demo/vms/rec-dst/vnc/playback
```

### The same steps over REST

```shell
ADMIN_TOKEN=$(cat admin.token) VIEWER_TOKEN=$(cat viewer.token) ./validate-vnc-recording.sh
```

The script stops at step 4 for you to type in the `rec-src` console, and at
step 8 records the screen for 10 s. It saves both recordings in
`./vnc-recording-results/` and checks the keyboard file has only key and
pointer events and the framebuffer file is a complete gzip stream.

### Lifecycle checks

```shell
# a kill ends the recordings of the VM: the next list shows them stopped
curl -X POST -H "X-Phenix-Auth-Token: Bearer $(cat admin.token)" -d '{"type":"fb"}' \
  http://localhost:3000/api/v1/experiments/vnc-demo/vms/rec-dst/vnc/recordings
docker exec phenix phenix vm kill vnc-demo rec-dst
curl -s -H "X-Phenix-Auth-Token: Bearer $(cat admin.token)" \
  http://localhost:3000/api/v1/experiments/vnc-demo/vms/rec-src/vnc/recordings | jq

# phenix keeps no state of its own: a restart of phenix ui loses nothing
docker restart phenix

# an experiment stop ends every recording; the files stay
docker exec phenix phenix experiment stop vnc-demo
ls /phenix/images/vnc-demo/files/vnc/*/
```

Play a screen recording outside the browser with minimega's `rfbplay`:
`rfbplay /phenix/images/vnc-demo/files/vnc/rec-src/<id>.fb out.mp4` (needs
`ffmpeg`).

## Cleanup

```shell
docker exec phenix phenix experiment stop vnc-demo
docker exec phenix phenix experiment delete vnc-demo
docker exec phenix phenix config delete topology/vnc-recording-demo scenario/vnc-recording-demo role/vnc-recording-viewer
```
