# ZFS Dashboard for Proxmox (Cockpit plugin)

A friendly dashboard for ZFS pools, drives, datasets and sharing on a Proxmox VE host,
running as a [Cockpit](https://cockpit-project.org/) plugin.

**Phase 1 is read-only.** It only runs commands that look; nothing on the server is changed.

## What it shows

- **Overview** – status banner, space, drive health, last scrub, snapshots, every pool.
- **Datasets** – datasets in the selected pool, their settings, what uses them
  (SMB shares, NFS, container bind mounts, Proxmox backup storage) and copy-ready connect lines.
- **Drives** – the selected pool drawn as mirrors/RAIDZ groups, the boot pool (always),
  drives not in any pool, and full SMART details per drive.
- **Settings** – what it's connected to (Proxmox, pools, Samba container, NFS server),
  ZFS cache memory with a suggestion, and a Diagnostics list of every command's raw output.

People & sharing, Snapshots and Backups are placeholders until later phases.

## Requirements

- Proxmox VE 9 (OpenZFS 2.3+, for JSON output) with `smartmontools` (installed by default)
- Cockpit: `apt install --no-install-recommends cockpit`
- Logged into Cockpit as `root` (or a sudo user with administrative access turned on)

## Install

In the Proxmox web Shell (node → Shell):

```sh
apt install git
git clone https://github.com/<you>/zfs-dashboard /opt/zfs-dashboard
ln -s /opt/zfs-dashboard /usr/share/cockpit/zfs-dashboard
```

Refresh Cockpit. **ZFS Dashboard** appears in the sidebar
(direct link: `https://<host>:9090/zfs-dashboard`).

## Update

```sh
cd /opt/zfs-dashboard && git pull
```

Then refresh the browser. To go back to an older version: `git checkout <tag>`.

## Commands it runs (phase 1)

`zpool status -j`, `zpool list -j`, `zfs list -j`, `zfs list -t snapshot`, `findmnt /`,
`lsblk -J`, `realpath`, `smartctl -j -a`, `hostname`, `pveversion`, `pvesh get` (containers,
their configs, storage), `pct exec <id> -- test -f /etc/samba/smb.conf`,
`pct exec <id> -- cat /etc/samba/smb.conf`, `dpkg-query`/`systemctl is-active` (NFS),
and reads of `/proc/spl/kstat/zfs/arcstats` and `/proc/meminfo`.

## Layout

```
manifest.json        Cockpit menu entry
index.html           Page shell
css/style.css        All styling (Cockpit blocks inline styles in markup)
js/app.js            Tabs, pool switch, refresh
js/util.js           DOM builder, command runner, formatting
js/data/             One file per source: zfs, disks (lsblk + SMART), pve (Proxmox + Samba + NFS), system (RAM/ARC)
js/views/            One file per page
```

If something looks wrong, open **Settings → Diagnostics → Copy all** and paste the output.
