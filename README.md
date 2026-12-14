# Proxmox ZFS Dashboard (Cockpit plugin)

A friendly dashboard for ZFS pools, drives, datasets, sharing and backups on a Proxmox VE host,
running as a [Cockpit](https://cockpit-project.org/) plugin.

Repository: <https://github.com/rockyhawk64/proxmox-zfs-dashboard>

## Pages

- **Overview**: health banner, space, drives, last scrub, snapshots, every pool. Read-only.
- **People & sharing**: Samba logins, what each person can open, SMB shares, and NFS.
- **Datasets**: datasets in the selected pool, their settings, what uses them, and connect lines.
  Create new datasets and change their settings. Deleting is shown as a command.
- **Snapshots**: automatic schedules per dataset (saved to sanoid's own config), the snapshot list,
  taking one now, and the path to copy files back from. Roll back and delete are shown as commands.
- **Backups**: dated copies on a USB drive, and Proxmox's own container and VM backup jobs.
- **Drives**: pools drawn as mirrors or RAIDZ groups, the boot pool, pools found on drives but not
  imported (with Import where it's safe), drives not in a pool, SMART details, and adding or replacing a drive.
- **Settings**: connections, ZFS cache limit, scrub and SMART schedules, pool options, Diagnostics.

## Requirements

- Proxmox VE 9 (OpenZFS 2.3 or later) with `smartmontools` and `rsync` (both installed by default)
- Cockpit: `apt install --no-install-recommends cockpit`
- Automatic snapshots: `apt install sanoid`
- NFS sharing: `apt install nfs-kernel-server`
- SMB sharing: a container running Samba
- Logged into Cockpit as `root`

## Install

In the Proxmox web Shell (node, then Shell):

```sh
apt install -y git
git clone https://github.com/rockyhawk64/proxmox-zfs-dashboard /opt/zfs-dashboard
ln -s /opt/zfs-dashboard /usr/share/cockpit/zfs-dashboard
```

Refresh Cockpit and **ZFS Dashboard** appears in the sidebar.

## Update

```sh
cd /opt/zfs-dashboard && git pull
```

Then refresh the browser.

## How it finds things

Nothing is configured in the dashboard itself. It reads each service's own state, so changes made
elsewhere (the Proxmox web interface, the shell, other tools) show up too.

- **ZFS**: every imported pool from `zpool status` and `zfs list`. The pool that holds `/` is shown
  as the boot pool. Every other pool appears in the pool selector.
- **Pools not imported**: when `lsblk` shows ZFS partitions outside the imported pools, the dashboard runs
  `zpool import -d /dev/disk/by-id` (which only lists) to see what's on them. That scan reads every drive,
  so it runs again only when those partitions change or Refresh is pressed. A pool whose drives are passed
  through to a VM is shown as in use, with the commands to free it. Pools inside VM disks aren't listed.
- **Drives**: `lsblk` and `smartctl`. Pool drives are matched through their `/dev/disk/by-id` names.
  Drives outside a pool are In use (passed to a VM, mounted, or under LVM, RAID or encryption),
  Has data (partitions or a filesystem), or Empty.
- **Proxmox**: containers, VMs, bind mounts, passed-through drives, storage and backup jobs through `pvesh`.
- **Samba**: install Samba in a container (any distribution) with `/etc/samba/smb.conf`. The dashboard
  checks every running container for that file and uses the first one it finds. If more than one has
  it, People & sharing has a Change option. Logins come from `pdbedit`, groups from `getent`, and shares
  from `smb.conf`, with container paths mapped back to datasets through the container's bind mounts.
  Shares made by the dashboard write files as an account named `nas` if one exists in the container,
  so everyone's files share one owner. A share whose folder belongs to someone else shows Can't write,
  with the `chown` command in its (i).
- **NFS**: install `nfs-kernel-server` on the host. Exports use each dataset's own `sharenfs` property,
  limited to the host's local network.
- **Snapshots**: install `sanoid` on the host. Schedules are its sections in `/etc/sanoid/sanoid.conf`.
- **USB backups**: any USB drive with an ext4, XFS or Btrfs filesystem. A drive is used for backups once
  it holds `.zfs-dashboard-backup.json`.
- **Health check schedules**: systemd timers named `zfs-dashboard-*`, listed with
  `systemctl list-timers 'zfs-dashboard-*'`.
- **Dashboard settings**: only the chosen Samba container and the datasets ticked for USB backups,
  in `/etc/zfs-dashboard/settings.json`.

## What it changes on the host

Only when you press a button or change a setting:

| Action | What runs |
| --- | --- |
| Take snapshot | `zfs snapshot <dataset>@<name>` (default `manual-<date>`) |
| Save a snapshot schedule | Edits that dataset's section in `/etc/sanoid/sanoid.conf` |
| Turn on sanoid | `systemctl enable --now sanoid.timer` |
| New dataset, change a setting | `zfs create`, `zfs set`, `zfs inherit` |
| Add person, change password | `useradd`, `smbpasswd` inside the Samba container |
| Remove person | `smbpasswd -x`, `userdel` inside the container, and removes them from shares. Files stay. |
| Change access, share or unshare | Edits share sections of the container's `smb.conf` (checked with `testparm`, old copy kept as `smb.conf.bak`) |
| Share a dataset not yet in the container | `pct set <id> -mpN <dataset>,mp=/mnt/<name>` |
| Restart or start the Samba container | `pct reboot <id>`, `pct start <id>` |
| NFS access | `zfs set sharenfs=rw=@<subnet>` (or `ro=`, or `off`) |
| Add a drive to a mirror | `zpool attach <pool> <drive> <new drive>` |
| Reset a drive's error counts | `zpool clear <pool> <drive>` |
| Import a pool | `zpool import -d /dev/disk/by-id -N <id> [new name]` (`-f` only after confirming the other system is shut down), then `zfs set mountpoint=/mnt/<name>` if chosen, and `zfs mount -a` |
| USB: Open, Use for backups, Eject | `mount`, writes `.zfs-dashboard-backup.json` and a `backups` folder, `umount` |
| USB: Back up now, Check, Restore | Runs `usb-backup.sh`, `usb-verify.sh` or `usb-restore.sh` from `scripts/` with `systemd-run` |
| Add a backup job | `pvesh create /cluster/backup`, plus `zfs create` and `pvesm add dir` when saving to a new dataset |
| Edit, run or delete a backup job | `pvesh set` or `pvesh delete /cluster/backup/<id>`, `vzdump` with `systemd-run`. Deleting a job keeps its backups. |
| Cache limit, Apply | Writes `zfs_arc_max`, `/etc/modprobe.d/zfs.conf`, runs `update-initramfs -u -k all` |
| Health check schedules | `zfs-dashboard-*` systemd timers and `/usr/local/lib/zfs-dashboard/task.sh` |
| Scrub now, Quick test now | `zpool scrub`, `smartctl -t short` |
| Pool options | `zpool set autoexpand`, `zfs set compression` on the pool |
| Change Samba container | `/etc/zfs-dashboard/settings.json` |

Every change asks for confirmation in a dialog first.

Never run by the dashboard, only shown as commands: deleting datasets, snapshots or backups, rolling
back, taking a drive out of a mirror, replacing a RAIDZ drive, wiping or formatting drives, `chown -R`,
and installing packages.

To replace a mirror drive, add the new drive, wait for copying to finish, then take the old one out
with the command the Drives page shows.

SMART checks use `smartctl -n standby`, so drives that have spun down aren't woken by the dashboard.

## USB backups

Each backup is a dated folder in `backups/` on the drive with a complete copy of each chosen dataset,
taken from a temporary snapshot so it's consistent. Files that haven't changed are hard links to the
previous backup, so they take no extra space, and any backup can be deleted without affecting the others.
Next to each dataset's folder is a `.sha256` list of every file. The drive needs ext4, XFS or Btrfs.

- **Back up now** runs `scripts/usb-backup.sh`.
- **Check** runs `scripts/usb-verify.sh`, which re-reads a backup and compares every file with its checksum.
- **Restore** lets you browse a backup, pick a folder or file, and copies it with `scripts/usb-restore.sh`
  into a new `restored-<date>` folder in the dataset you choose. Nothing that already exists is changed,
  and the restored files take the owner of the dataset's own folder so shares can use them.

The scripts are copied to `/usr/local/lib/zfs-dashboard/` and run with `systemd-run`, so they keep going
if the browser is closed. Progress is written to `backups/.status` and `backups/.progress` on the drive.

## Trying it on a test pool

```sh
mkdir -p /var/lib/zfs-test
for i in 1 2 3 4 5; do truncate -s 2T /var/lib/zfs-test/disk$i.img; done
zpool create -o cachefile=none -O compression=lz4 -O atime=off -m /mnt/testpool testpool \
  mirror /var/lib/zfs-test/disk1.img /var/lib/zfs-test/disk2.img \
  mirror /var/lib/zfs-test/disk3.img /var/lib/zfs-test/disk4.img
```

Unused `.img` files next to a test pool's files show as spare drives, so adding and replacing
drives can be tried. Remove it with `zpool destroy testpool && rm -rf /var/lib/zfs-test /mnt/testpool`.

## Layout

```
manifest.json        Cockpit menu entry
index.html           Page shell
css/style.css        All styling
js/app.js            Tabs, pool switch, refresh, action progress messages
js/util.js           DOM builder, command runner, formatting
js/data/             One file per source: zfs, disks, imports, pve, samba, backups, snapshots, settings, system, config
js/views/            One file per page
scripts/             USB backup, check and restore scripts (copied to /usr/local/lib/zfs-dashboard when used)
```

If something looks wrong, open **Settings, Diagnostics, Copy all** and paste the output.
