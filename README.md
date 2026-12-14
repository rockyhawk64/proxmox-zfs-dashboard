# Proxmox ZFS Dashboard (Cockpit plugin)

A friendly dashboard for ZFS pools, drives, datasets and snapshots on a Proxmox VE host,
running as a [Cockpit](https://cockpit-project.org/) plugin.

Repository: <https://github.com/rockyhawk64/proxmox-zfs-dashboard>

## What it does

- **Overview** – status banner, space, drive health, last scrub, snapshots, every pool. Read-only.
- **Datasets** – datasets in the selected pool, their settings, what uses them
  (SMB shares, NFS, container bind mounts, Proxmox backup storage) and copy-ready connect lines.
- **Snapshots** – automatic schedules per dataset (saved to sanoid's own config), the snapshot
  list, taking one now, and the path to copy files back from. Roll back and delete are shown
  as commands to run yourself, never run by the dashboard.
- **Drives** – the selected pool drawn as mirrors/RAIDZ groups, the boot pool (always),
  drives not in any pool (including ones passed through to a VM), and SMART details per drive.
- **Settings** – what it's connected to, the ZFS cache limit, scrub and SMART test schedules,
  pool options, and Diagnostics (raw output of every command).

People & sharing and Backups are placeholders until later phases.

## Requirements

- Proxmox VE 9 (OpenZFS 2.3+, for JSON output) with `smartmontools` (installed by default)
- Cockpit: `apt install --no-install-recommends cockpit`
- For automatic snapshots: `apt install sanoid`
- Logged into Cockpit as `root` (or a sudo user with administrative access turned on)

## Install

In the Proxmox web Shell (node → Shell):

```sh
apt install -y git
git clone https://github.com/rockyhawk64/proxmox-zfs-dashboard /opt/zfs-dashboard
ln -s /opt/zfs-dashboard /usr/share/cockpit/zfs-dashboard
```

Refresh Cockpit. **ZFS Dashboard** appears in the sidebar
(direct link: `https://<host>:9090/zfs-dashboard`).

## Update

```sh
cd /opt/zfs-dashboard && git pull
```

Then refresh the browser. To go back to an older version: `git checkout <tag>`.

## What it changes on the host

Only when you press a button or change a setting:

| Action | What runs |
| --- | --- |
| Take snapshot now | `zfs snapshot <dataset>@manual-<date>` |
| Save a snapshot schedule | Edits that dataset's section in `/etc/sanoid/sanoid.conf` (other sections are kept) |
| Turn on sanoid | `systemctl enable --now sanoid.timer` |
| Cache limit → Apply | Writes `/sys/module/zfs/parameters/zfs_arc_max`, sets `zfs_arc_max` in `/etc/modprobe.d/zfs.conf`, runs `update-initramfs -u -k all` |
| Health check schedules | Creates `zfs-dashboard-{scrub,smart-short,smart-long}` systemd timers and `/usr/local/lib/zfs-dashboard/task.sh` |
| Scrub now / Quick test now | `zpool scrub <pool>` / `smartctl -t short <drive>` |
| Grow when bigger drives are added | `zpool set autoexpand=on <pool>` (or `off`) |
| Compression for new datasets | `zfs set compression=<value> <pool>` |

To remove the schedules: `systemctl disable --now 'zfs-dashboard-*.timer'`.

## Layout

```
manifest.json        Cockpit menu entry
index.html           Page shell
css/style.css        All styling (Cockpit blocks inline styles in markup)
js/app.js            Tabs, pool switch, refresh, action progress messages
js/util.js           DOM builder, command runner, formatting
js/data/             One file per source: zfs, disks (lsblk + SMART), pve (Proxmox, Samba, NFS),
                     system (RAM/ARC), snapshots (sanoid), settings (timers, cache limit, pool options)
js/views/            One file per page
```

If something looks wrong, open **Settings → Diagnostics → Copy all** and paste the output.
