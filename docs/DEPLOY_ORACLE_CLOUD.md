# Secure DuoBoard deployment on Oracle Cloud

This is a beginner walkthrough for deploying DuoBoard to one Oracle Cloud
Infrastructure (OCI) Compute VM running Ubuntu 24.04. It explains the cloud
setup, firewall, HTTPS, Linux service, and routine maintenance.

## What you will build

```text
Visitors ── HTTPS / WSS ──> Nginx on your OCI VM
                                ├── Vite frontend files
                                └── /api and /ws ──> Daphne / Django
                                                        └── in-memory SQLite
```

The browser and backend use the same domain. Nginx serves the frontend and
forwards the HTTP API and WebSocket traffic to Daphne, which listens only on
the VM's private loopback address (`127.0.0.1`). The current room coordination
and Channels layer are in-memory, so this guide uses one Daphne process on one
VM. Do not add more workers or VM instances.

> **Costs:** OCI prices, free-tier eligibility, and capacity vary by account,
> region, and date. Review the cost estimate and set a budget alert before
> creating resources. A public IP, compute VM, boot volume, backups, or domain
> may incur charges. This guide does not create resources for you.

## Before you begin

Have these ready:

- An OCI account with multi-factor authentication enabled.
- A computer with a terminal (these examples use macOS/Linux).
- An SSH key pair, or create one in step 4.
- A domain name, for example `board.example.com`. You can register one with
  any domain registrar. HTTPS and a domain are strongly recommended; an
  unsecured public-IP URL is not a suitable production setup.
- Access to this GitHub repository. If it is private, use a read-only deploy
  key; do not put a GitHub access token in a command or repository file.
- A Supabase project only if you want optional account signup/sign-in.

Whenever you see `board.example.com`, replace it with your own domain. Replace
`YOUR_PUBLIC_IP` with your own public IPv4 address. Do not paste private keys,
passwords, or Django secrets into this chat or commit them to Git.

## 1. Secure your OCI account and check costs

1. Sign in at [cloud.oracle.com](https://cloud.oracle.com/).
2. Enable MFA for your OCI account and save its recovery method somewhere
   private.
3. Choose the home region closest to your users. OCI regions cannot always be
   changed later for existing resources.
4. Open OCI's cost/budget area and create a budget with an email alert before
   provisioning. Check the estimated monthly cost for the VM, storage, and
   public networking you select. Do not assume a shape is free just because it
   appears in a free-tier list.
5. In **Identity & Security → Compartments**, optionally create a compartment
   named `duoboard-prod` to keep these resources together. If you skip this,
   use the compartment you already have access to.

## 2. Create the network

The VCN (Virtual Cloud Network) is OCI's private network for the VM.

1. In the OCI navigation menu, open **Networking → Virtual Cloud Networks**.
2. Select **Start VCN Wizard** and choose the option to create a VCN with
   internet connectivity. This creates the network and internet gateway needed
   for a public website.
3. Give the VCN a recognizable name such as `duoboard-vcn`. Keep the created
   public subnet available for the VM.
4. Create a **Network Security Group (NSG)** for the VM, for example
   `duoboard-web-nsg`. Attach it to the VM's primary network interface when
   you create the VM in the next step.
5. Add only these **stateful ingress** rules to the NSG:

   | Protocol / port | Source | Purpose |
   | --- | --- | --- |
   | TCP `22` | Your public IP with `/32`, e.g. `198.51.100.27/32` | SSH administration |
   | TCP `80` | `0.0.0.0/0` | HTTP and certificate setup |
   | TCP `443` | `0.0.0.0/0` | HTTPS website and WebSockets |

   `198.51.100.27` is a documentation example, not your address. Replace it
   with the public IP of the network you will SSH from. If your ISP changes
   your IP, update the SSH rule before the next connection.
6. Do **not** create inbound rules for `3000`, `6379`, `9090`, `3001`, or
   `16686`. Those are application, cache, or monitoring ports and should not
   be reachable from the internet.
7. Review the subnet's **Security List** too. OCI security lists and NSGs both
   apply; a broad rule in either one can leave a port exposed. Remove any
   SSH-from-anywhere rule and any rules for ports not listed above.
8. Ensure the NSG permits outbound connections needed for DNS (UDP and TCP
   port `53`), web downloads and certificate renewal (TCP ports `80` and
   `443`), and time synchronization (UDP port `123`). These are **egress**
   rules; they do not open those ports to inbound internet traffic. If you
   prefer a simpler initial setup, OCI's default allow-all egress rule can be
   retained, then narrowed after deployment.

OCI recommends NSGs for grouping rules by application. See the official
[security rules guide](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/securityrules.htm).

## 3. Create the Ubuntu VM

1. Open **Compute → Instances → Create instance**.
2. Select the `duoboard-prod` compartment (if you created it), and name the
   instance `duoboard-vm`.
3. For the image, select **Canonical Ubuntu 24.04**. This guide's commands
   assume Ubuntu, not Oracle Linux.
4. Choose an available VM shape that fits your budget. A small VM can run the
   app, but building the frontend uses extra memory. Check the cost estimate
   and regional availability before creating it.
5. Under networking, select the VCN and **public subnet** from step 2, enable
   a public IPv4 address, and attach `duoboard-web-nsg`.
6. For SSH keys, use an existing key or create one on your own computer as
   described next. The **public** key goes into OCI; the **private** key stays
   on your computer.
7. Review the estimated cost and click **Create**.
8. When the instance state is **Running**, open its details and copy its
   public IPv4 address.

For Oracle's console walkthrough, see
[Creating an instance](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/launchinginstance.htm).

### Create an SSH key on macOS/Linux

If you do not already have a key, run this on **your own computer**, not on the
new VM:

```sh
ssh-keygen -t ed25519 -a 100 -C "duoboard-oci" -f ~/.ssh/duoboard_oci
```

Choose a passphrase when prompted. This creates:

- `~/.ssh/duoboard_oci` — private key; keep it private and backed up safely.
- `~/.ssh/duoboard_oci.pub` — public key; this is the one you provide to OCI.

When creating the VM, select **Paste public keys** and paste the output of:

```sh
cat ~/.ssh/duoboard_oci.pub
```

Never upload, paste, email, or commit `~/.ssh/duoboard_oci`.

## 4. Point your domain at the VM and connect

### Add DNS

At your domain registrar or DNS provider, create an `A` record:

| Field | Value |
| --- | --- |
| Type | `A` |
| Name / Host | `board` (or the subdomain you chose) |
| Value / Target | The VM's public IPv4 address |
| TTL | Provider default |

Wait for DNS to update before requesting an HTTPS certificate. The domain
should resolve to the VM's public IP.

### Connect over SSH

From your computer, restrict access to the private key and connect as Ubuntu's
default account:

```sh
chmod 600 ~/.ssh/duoboard_oci
ssh -i ~/.ssh/duoboard_oci ubuntu@YOUR_PUBLIC_IP
```

Replace `YOUR_PUBLIC_IP` with the address copied from OCI. If SSH times out,
check the VCN security list, NSG rule, public IP, and your current source IP.
Keep the private key on your computer.

## 5. Patch and firewall the VM

Run the following commands **after connecting to the VM**:

```sh
sudo apt update
sudo apt full-upgrade -y
sudo apt install -y \
  git curl nginx certbot python3-certbot-nginx \
  python3.12 python3.12-venv python3-pip sqlite3 \
  ufw unattended-upgrades
```

Set the VM firewall to allow only SSH, HTTP, and HTTPS. Replace the sample
address with the public IP from which you administer the VM:

```sh
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from 198.51.100.27/32 to any port 22 proto tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw status verbose
```

Verify the SSH allow rule and OCI network rules **before** enabling UFW. Keep
your current SSH session open, then run:

```sh
sudo ufw enable
```

Open a second terminal and confirm you can still SSH in before closing the
first session. If you cannot reconnect, do not close the working session;
correct the UFW or OCI rule first. SSH, HTTP, and HTTPS must be allowed both by
OCI and by UFW.

Enable unattended security updates:

```sh
sudo dpkg-reconfigure --priority=low unattended-upgrades
```

Choose **Yes** if prompted. Continue to install normal updates and reboot the
VM when Ubuntu's security updates require it.

### Optional SSH hardening

Do this only after key-based SSH works in a second terminal. Keep an existing
SSH session open while testing the new settings:

```sh
sudoedit /etc/ssh/sshd_config.d/60-duoboard.conf
```

Add:

```text
PubkeyAuthentication yes
PasswordAuthentication no
PermitRootLogin no
```

Validate the configuration and reload SSH:

```sh
sudo sshd -t
sudo systemctl reload ssh
```

Open another SSH connection and confirm it works before closing the earlier
sessions. If it fails, restore access using the still-open session or OCI's
console recovery options.

## 6. Install Node.js and create a service account

Install Node.js 22.12 or newer using the
[official Node.js instructions](https://nodejs.org/en/download/). Then install
npm 11:

```sh
sudo npm install --global npm@11
node --version
npm --version
python3.12 --version
```

The project requires Node.js 22.12+, npm 11, and Python 3.12.

Create a separate Linux account so the web application does not run as root:

```sh
sudo useradd --system --create-home --home-dir /opt/duoboard --shell /usr/sbin/nologin duoboard
sudo install -d -o duoboard -g duoboard /opt/duoboard/app
```

Clone the repository into the empty application directory. Replace the URL
with the repository you own:

```sh
sudo -u duoboard git clone https://github.com/YOUR-ACCOUNT/YOUR-REPOSITORY.git /opt/duoboard/app
```

For a private repository, use a read-only Git deploy key. Do not put a GitHub
personal access token in the URL or in shell history.

## 7. Install Python and JavaScript dependencies

Create a Python virtual environment and install the backend packages:

```sh
sudo -u duoboard python3.12 -m venv /opt/duoboard/venv
sudo -u duoboard /opt/duoboard/venv/bin/pip install \
  -r /opt/duoboard/app/apps/django/requirements.txt
```

Install the JavaScript packages:

```sh
cd /opt/duoboard/app
sudo -u duoboard npm ci
```

### Optional Supabase accounts

If enabling sign-up/sign-in, create the Vite production settings file **before
building**:

```sh
sudo install -o duoboard -g duoboard -m 600 /dev/null \
  /opt/duoboard/app/apps/web/.env.production.local
sudo -u duoboard nano /opt/duoboard/app/apps/web/.env.production.local
```

Add only your Supabase project's URL and public anon/publishable key:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-or-publishable-key
```

Do not use the Supabase `service_role` key in the browser or in any `VITE_`
variable. The file is Git-ignored, and the values are embedded into the
frontend at build time. Run [`../supabase/profiles.sql`](../supabase/profiles.sql)
in Supabase's SQL Editor. Later, add `https://board.example.com` to Supabase
Auth's site and redirect URL settings.

## 8. Configure Django secrets and database

Generate a Django secret on the VM. Copy the output directly into the protected
environment file in the next step; do not commit it or share it:

```sh
python3.12 -c 'import secrets; print(secrets.token_urlsafe(50))'
```

Create a root-owned environment file that only root can read:

```sh
sudo install -o root -g root -m 600 /dev/null /etc/duoboard.env
sudoedit /etc/duoboard.env
```

Add these lines, replacing the domain and secret:

```dotenv
DJANGO_DEBUG=false
DJANGO_SECRET_KEY=PASTE_THE_GENERATED_SECRET_HERE
DJANGO_ALLOWED_HOSTS=board.example.com
APP_ORIGIN=https://board.example.com
LOG_LEVEL=INFO
```

`APP_ORIGIN` must be the exact public origin: `https://` plus your domain,
without a path or trailing slash. `DJANGO_ALLOWED_HOSTS` is the domain only,
without a scheme or port. SQLite is process-memory only and no board data is
written to disk.

Check the environment file's permissions:

```sh
sudo stat -c '%a %U:%G %n' /etc/duoboard.env
```

Expected: `600 root:root /etc/duoboard.env`.

Apply migrations and run Django's configuration check:

```sh
cd /opt/duoboard/app/apps/django
sudo -u duoboard /opt/duoboard/venv/bin/python manage.py migrate --noinput
sudo -u duoboard /opt/duoboard/venv/bin/python manage.py check
```

## 9. Run Daphne as a restricted system service

Create the systemd service file:

```sh
sudoedit /etc/systemd/system/duoboard.service
```

Use:

```ini
[Unit]
Description=DuoBoard Django ASGI server
After=network.target

[Service]
Type=simple
User=duoboard
Group=duoboard
WorkingDirectory=/opt/duoboard/app/apps/django
EnvironmentFile=/etc/duoboard.env
UMask=0077
ExecStart=/opt/duoboard/venv/bin/daphne -b 127.0.0.1 -p 3000 duoboard.asgi:application
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

The service runs as `duoboard`, not root. `ProtectSystem` makes the rest of the
filesystem read-only to the service. SQLite always keeps room state out of the
filesystem. Daphne binds to loopback, not the public network.

Load and start it:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now duoboard
sudo systemctl status duoboard --no-pager
```

If it fails, inspect the service log before proceeding:

```sh
sudo journalctl -u duoboard -n 100 --no-pager
```

## 10. Configure Nginx

Nginx is the public web server. It serves the built React app and passes API
and WebSocket requests to Daphne. Create its site file:

```sh
sudoedit /etc/nginx/sites-available/duoboard
```

Replace `board.example.com` with your domain:

```nginx
server {
    listen 80;
    server_name board.example.com;
    server_tokens off;
    root /opt/duoboard/app/apps/web/dist;
    index index.html;

    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /ws/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 86400;
    }

    location = /healthz {
        proxy_pass http://127.0.0.1:3000/healthz;
        proxy_set_header Host $host;
    }

    location / {
        try_files $uri $uri/ /index.html;
        add_header X-Content-Type-Options "nosniff" always;
        add_header X-Frame-Options "DENY" always;
        add_header Referrer-Policy "no-referrer" always;
    }
}
```

Enable the site and validate the syntax before reloading:

```sh
sudo ln -s /etc/nginx/sites-available/duoboard /etc/nginx/sites-enabled/duoboard
sudo nginx -t
sudo systemctl reload nginx
```

If `ln` says the link already exists, inspect it rather than deleting it
blindly. The default Nginx welcome page is not DuoBoard; if it appears, check
that your domain's `server_name` and enabled site are correct.

## 11. Enable HTTPS

Before requesting a certificate, make sure:

- The DNS `A` record points to this VM.
- OCI and UFW allow inbound TCP ports `80` and `443`.
- Nginx is running and answers for your domain.

Request a Let's Encrypt certificate:

```sh
sudo certbot --nginx -d board.example.com
```

Enter an email address for certificate expiry notices and choose the option to
redirect HTTP to HTTPS. Certbot updates Nginx and renews the certificate
automatically. Test renewal:

```sh
sudo certbot renew --dry-run
```

Only use the app at `https://board.example.com`. Confirm that
`APP_ORIGIN=https://board.example.com` in `/etc/duoboard.env`, then restart:

```sh
sudo systemctl restart duoboard
curl -fsS https://board.example.com/healthz
```

The health check should return `{"ok":true}`. Do not add an HSTS header until
HTTPS is confirmed and every hostname that would be covered by it supports
HTTPS.

## 12. Verify the app

1. Open `https://board.example.com` in a browser. The browser should show a
   valid HTTPS connection with no certificate warning.
2. Create a board and open its invitation in another browser or device.
3. Draw on both boards and confirm that strokes and cursors synchronize.
4. Open browser developer tools. Check that `/api` requests succeed and the
   `/ws` connection stays open. There should be no mixed-content or CORS errors.
5. If Supabase is configured, test account creation and email confirmation.

On the VM, confirm Daphne is only listening locally:

```sh
sudo ss -lntp | grep ':3000'
```

The listening address should be `127.0.0.1:3000`, not `0.0.0.0:3000`. If it is
publicly bound, stop the service and correct its `ExecStart` command before
continuing.

## 13. Confirm ephemeral board data

No board database backup is created. SQLite and Redis cache entries contain
only the current process's room state and do not survive a service restart.
Restarting the service intentionally removes active boards and any board
history retained in memory.

## 14. Update DuoBoard safely

Before updating, note that active board sessions will be lost. Then pull the code, rebuild the
frontend, apply migrations, and restart the service:

```sh
cd /opt/duoboard/app
sudo -u duoboard git pull --ff-only
sudo -u duoboard npm ci
sudo -u duoboard /opt/duoboard/venv/bin/pip install \
  -r /opt/duoboard/app/apps/django/requirements.txt
sudo -u duoboard npm run build --workspace @duoboard/shared
sudo -u duoboard npm run build --workspace @duoboard/web
cd /opt/duoboard/app/apps/django
sudo -u duoboard /opt/duoboard/venv/bin/python manage.py migrate --noinput
sudo systemctl restart duoboard
sudo systemctl status duoboard --no-pager
```

Because Vite reads Supabase settings while building, keep
`apps/web/.env.production.local` in place when rebuilding if accounts are
enabled. Never overwrite `/etc/duoboard.env` with a file from Git.

## Troubleshooting

| Symptom | First checks |
| --- | --- |
| SSH times out | Public IP, SSH key, OCI NSG, subnet Security List, UFW, and the source IP `/32` |
| Nginx shows its welcome page | DNS, `server_name`, enabled site symlink, and `nginx -t` |
| `502 Bad Gateway` | `systemctl status duoboard` and `journalctl -u duoboard -n 100` |
| API returns `403` | `APP_ORIGIN` must exactly match `https://` plus the browser domain |
| WebSocket disconnects | Nginx `/ws/` upgrade headers, Daphne status, HTTPS, and browser network panel |
| Signup is unavailable | Vite build variables, profile SQL, Supabase redirect allow list, and rebuild |
| Database memory error | Confirm in-memory SQLite settings and inspect Daphne startup logs |

Useful commands:

```sh
sudo journalctl -u duoboard -f
sudo nginx -t
sudo systemctl reload nginx
sudo systemctl status nginx --no-pager
sudo ufw status verbose
```

## Security checklist

- [ ] OCI account MFA is enabled and a budget alert is configured.
- [ ] SSH ingress is restricted to your IP; key-based SSH works before disabling passwords.
- [ ] Only ports `22` (restricted), `80`, and `443` are allowed inbound.
- [ ] UFW and OCI network rules agree; port `3000` is not public.
- [ ] `DJANGO_DEBUG=false`; the Django secret is unique and stored in a `600` root-owned file.
- [ ] Daphne runs as the `duoboard` user and binds to `127.0.0.1`.
- [ ] Nginx serves the app over HTTPS and WebSockets use WSS.
- [ ] In-memory SQLite is configured and no board disk volume or database backup is used.
- [ ] No Supabase `service_role` key or private SSH key is on the VM or in Git.
- [ ] Only one backend process is running.

Board links are invitations: anyone holding a valid invitation can attempt to
join while a seat is available. Optional Supabase sign-in does not currently
gate board access.

## Official references

- [OCI: Create a Compute instance](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/launchinginstance.htm)
- [OCI: Security rules](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/securityrules.htm)
- [Node.js downloads](https://nodejs.org/en/download/)
- [Certbot instructions](https://certbot.eff.org/instructions)
