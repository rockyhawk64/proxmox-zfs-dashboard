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
- **Drives**: pools drawn as mirrors or RAIDZ groups, the boot pool, drives not in a pool,
  SMART details, and adding or replacing a drive.
- **Settings**: connections, ZFS cache limit, scrub and SMART schedules, pool options, Diagnostics.

## Requirements

- Proxmox VE 9 (OpenZFS 2.3 or later) with `smartmontools` and `rsync` (both installed by default)
- Cockpit: `apt install --no-install-recommends cockpit`
- Automatic snapshots: `apt install sanoid`
- NFS sharing: `apt install nfs-kernel-server`
- SMB sharing: a container running Samba (steps below)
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

## Samba container

SMB sharing runs in its own small container, so the Proxmox host stays clean. The dashboard
finds any running container that has `/etc/samba/smb.conf`.

```sh
# 1. Get the Debian 13 template
pveam update
T=$(pveam available --section system | awk '/debian-13-standard/ {print $2}' | tail -n 1)
pveam download local "$T"

# 2. Create the container (next free ID, 512 MB RAM, 4 GB disk, starts at boot)
ID=$(pvesh get /cluster/nextid)
pct create "$ID" "local:vztmpl/$T" --hostname samba --unprivileged 1 \
  --cores 1 --memory 512 --swap 0 --rootfs local-zfs:4 \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp --onboot 1 --features nesting=1
pct start "$ID"
sleep 5

# 3. Install Samba and create the "nas" account that shares write files as
pct exec "$ID" -- bash -c '
apt update && apt install -y samba
groupadd -g 1000 nas && useradd -u 1000 -g nas -M -s /usr/sbin/nologin nas
cat > /etc/samba/smb.conf <<EOF
[global]
   workgroup = WORKGROUP
   server string = Samba
   security = user
   map to guest = never
   load printers = no
   printing = bsd
   printcap name = /dev/null
   disable spoolss = yes
EOF
systemctl restart smbd'
echo "Samba container is $ID"
```

Then in the dashboard, **People & sharing**: add people, share a dataset, and set who can open it.

How files are owned: every share writes files as `nas`. Inside an unprivileged container that's
uid 1000, which the host sees as **101000**. A folder that belongs to someone else shows
**Can't write**, and its (i) has the `chown` command to hand it over. New datasets shared from the
dashboard are handed over automatically while they're still empty.

Give the container a fixed address (a DHCP reservation in your router) so `\\address\share` keeps working.

## What it changes on the host

Only when you press a button or change a setting:

| Action | What runs |
| --- | --- |
| Take snapshot now | `zfs snapshot <dataset>@manual-<date>` |
| Save a snapshot schedule | Edits that dataset's section in `/etc/sanoid/sanoid.conf` |
| Turn on sanoid | `systemctl enable --now sanoid.timer` |
| New dataset, change a setting | `zfs create`, `zfs set`, `zfs inherit` |
| Add person, change password | `useradd`, `smbpasswd` inside the Samba container |
| Remove person | `smbpasswd -x`, `userdel` inside the container, and removes them from shares. Files stay. |
| Change access, share or unshare | Edits share sections of the container's `smb.conf` (checked with `testparm`, old copy kept as `smb.conf.bak`) |
| Share a dataset not yet in the container | `pct set <id> -mpN <dataset>,mp=/mnt/<name>` |
| Restart container | `pct reboot <id>` |
| NFS access | `zfs set sharenfs=rw=@<subnet>` (or `ro=`, or `off`) |
| Add a drive to a mirror | `zpool attach <pool> <drive> <new drive>` |
| Replace a drive | `zpool replace <pool> <drive> <new drive>` |
| USB: Open, Use for backups, Eject | `mount`, writes `.zfs-dashboard-backup.json` and a `backups` folder, `umount` |
| USB: Back up now, Check | Runs `/usr/local/lib/zfs-dashboard/usb-backup.sh` or `usb-verify.sh` with `systemd-run` |
| Set up container backups | `zfs create`, `pvesm add dir`, `pvesh create /cluster/backup` |
| Backup job schedule, keep, Run now | `pvesh set /cluster/backup/<id>`, `vzdump` with `systemd-run` |
| Cache limit, Apply | Writes `zfs_arc_max`, `/etc/modprobe.d/zfs.conf`, runs `update-initramfs -u -k all` |
| Health check schedules | `zfs-dashboard-*` systemd timers and `/usr/local/lib/zfs-dashboard/task.sh` |
| Scrub now, Quick test now | `zpool scrub`, `smartctl -t short` |
| Pool options | `zpool set autoexpand`, `zfs set compression` on the pool |
| Change Samba container | `/etc/zfs-dashboard/settings.json` |

Never run by the dashboard, only shown as commands: deleting datasets, snapshots or backups, rolling
back, taking a drive out of a mirror, wiping or formatting drives, `chown -R`, and installing packages.

## USB backups

Each backup is a dated folder in `backups/` on the drive with a full copy of each dataset, taken from
a temporary snapshot so it's consistent. Files that haven't changed are hard links to the previous
folder, so they take no extra space, and any folder can be deleted without affecting the others.
Next to each dataset's folder is a `.sha256` list of every file. **Check** re-reads the folder and
compares. The drive needs ext4, XFS or Btrfs.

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
js/data/             One file per source: zfs, disks, pve, samba, backups, snapshots, settings, system, config
js/views/            One file per page
```

If something looks wrong, open **Settings, Diagnostics, Copy all** and paste the output.
