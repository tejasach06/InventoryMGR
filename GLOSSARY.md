# Glossary

Canonical domain terminology for InventoryMGR.

## VM inventory entry

The InventoryMGR record of a virtual machine (VM).

## Virtual Host (Virtual Hosts)

A website name, domain, or host label mapped to one or more virtual machines (VMs).

- **Multiplicity**: A VM may host multiple virtual hosts; the same virtual host may also be served across multiple VMs (e.g. for high availability, reverse proxies, or load-balanced clusters).
- **Format**: Accepts standard domain names (e.g., `api.example.com`, `internal.corp`) as well as free-form website names and labels (e.g., `Intranet Portal`, `Staging Dashboard`).

## OS family

The broad kind of operating system on a VM inventory entry: Linux or Windows, or undefined when not recorded.

_Avoid_: OS type, platform (platform means the hypervisor, such as Proxmox or VMware)

## OS distribution

The operating system name recorded on a VM inventory entry, entered as free text, such as `Ubuntu 22.04 LTS` or `Server 2022 Datacenter`.

_Avoid_: OS name, distro

## Distribution bucket

The family an OS distribution belongs to, ignoring version, edition and case: Ubuntu, Debian, RHEL, AlmaLinux, Rocky Linux, CentOS, Oracle Linux, SUSE, Fedora, Windows Server or Windows. Two more buckets catch the rest: Other for a recorded OS distribution that matches no family, and Undefined for a blank one. Every VM inventory entry is in exactly one bucket. The OS distribution filter selects by bucket, not by the raw text.

_Avoid_: distro group, distribution family

## Admin

A user of InventoryMGR with the highest role. An Admin manages users and application settings through the app. The other roles are Editor, who can change inventory, and Viewer, who can only read it.

_Avoid_: superuser (that is the database owner account), administrator when the person with host access is meant

## Operator

A person with shell access to the host that runs InventoryMGR. An Operator is not a user of the app and holds no role in it. An Operator can recover access when no Admin can sign in, by creating an Admin or resetting a user's password from the host.

_Avoid_: admin, sysadmin
