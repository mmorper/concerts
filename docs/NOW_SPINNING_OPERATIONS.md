# Now Spinning: setup and operations

How to take the shared Raspberry Pi to a machine that hears the turntable, identifies songs and
drives the Apple TV, and how to find a problem later. Steps 1–11 are the Phase 0 checks. Step 12
installs and updates the listener.

**This guide covers Now Spinning only.** The Pi itself (its operating system, address, logins and
system updates), the UniFi connection and the Pi status reporter are covered by the Pi setup guide:
"UniFi MCP on Raspberry Pi — Setup Guide", kept in Mike's Unifi Administration project. It is private,
so there is no link here. If the two disagree about the Pi, that guide is right.

**Spec:** [`specs/implemented/global-now-spinning/global-now-spinning-spec.md`](specs/implemented/global-now-spinning/global-now-spinning-spec.md).
Its Phase 0 table numbers the checks; this guide says which step covers which check.
**Checklist to tick off as you go:** issue #688. The whole project is tracked in epic #687.

Commands are marked **Mac** (Terminal on your Mac), **Pi** (logged in to the Pi over SSH as
`pi`) or **Pi (now-spinning)** (in a shell as the `now-spinning` user, which step 3 sets up).
Anything in `<angle brackets>` is a value you fill in. `<pi-ip>` is the Pi's fixed address, listed
in the Pi setup guide under "Your setup at a glance".

---

## This Pi is shared

The Pi also runs the UniFi MCP servers, and the Pi setup guide owns the machine.

Those servers keep a UniFi console password on this Pi. Three rules follow, and every step below
keeps them:

- **Never reflash the card for Now Spinning.** It would wipe the UniFi servers. If the card
  itself fails, rebuild from the Pi setup guide first, then return to step 3 here.
- **Now Spinning runs as its own user, `now-spinning`.** That user can't log in and has no
  `sudo`, so it can't read the UniFi password. The `unifi-mcp` user can't read Now Spinning's
  token either.
- **This project's third-party code never runs as `pi` or as root.** That means `shazamio`,
  `pyatv` and, later, the listener. `pi` can become root, and root can read everything.

A few steps here can change the system that guide owns: `sudo` and home folder settings in step 3,
firmware in step 4, and (rarely) `config.txt` in step 5. Each is marked **Record this in the Pi setup
guide**, so that guide stays the full account of this machine. It already lists the log
cap that step 5 here sets. Step 12 here lists what Now Spinning itself adds.

**A widget watches Now Spinning.** The "Pi Health" widget, in the Unifi Administration project, shows
whether Now Spinning is working. The Pi setup guide covers the status reporter behind it. The
widget relies on three things from this project:

- the service's name, `now-spinning.service`
- the audio input's name, `Blackjack` (step 6)
- `https://concerts.morperhaus.org/api/now-spinning/month`, for the "last heard" date. It
  comes from this month's daily play counts, so there is no date until the month's first play.

**Tell the Unifi Administration project before changing any of these,** or the widget may report
a problem that isn't there.

---

## What you need

- The Raspberry Pi 5 that already runs the UniFi servers, in its case with the active cooler
- Its CanaKit 45 W USB-C power supply. Step 5 checks that the Pi sees it as a 5 A supply: the
  Blackjack draws its power from the Pi.
- Mackie Onyx Blackjack, its USB-A → USB-B cable, and the dual RCA → dual 1/4" cable
- An Ethernet cable to the switch in the AV cabinet
- Your Mac, on the same home network
- The Apple TV and its remote (step 10)

---

## Before the hardware arrives: try Shazam on your phone (check 2a, optional)

The Shazam app uses the same catalogue the Pi will query, so this answers the biggest question
early: does Shazam know your records, and what does it call them?

- Play the ten test records and Shazam a track or two from each.
- Write down exactly what it shows for the artist and the title, including extras like
  "(Remastered 2009)". The app's history keeps them all.
- Press and hold the Shazam button for Auto Shazam and let a whole side play. It logs each song,
  much as the Pi will at track changes.
- Leave the needle in the run-out groove for a minute. It should find nothing.

A match here is a strong sign, because the phone hears the record through speakers and room
noise, which is harder than the Pi's direct line feed. A miss is ambiguous: it may be the room.
Either way, step 8 still has to be done on the Pi.

---

## 1. Assemble the Pi

Skip this step if the Pi is already assembled and running.

1. **Active cooler.** Peel the backing off its thermal pads. Line its two spring pins up with
   the two holes beside the processor and press until they click. Plug its small 4-pin cable
   into the connector marked **FAN** on the board, between the GPIO header and the USB ports.
   The plug only fits one way; don't force it.
2. **Case.** Seat the Pi in the case's base. **Don't connect the case's own fan.** The active
   cooler is enough for this job and is close to silent; the case fan may run at full speed all
   the time. You can add it later if the temperature check in step 5 says so.
3. Fit the lid once the microSD card is in its slot on the underside.

---

## 2. The operating system: in the Pi setup guide

Step 2 of the Pi setup guide sets up the operating system, the network and SSH. Nothing to do here,
and don't reflash (see [This Pi is shared](#this-pi-is-shared)).

---

## 3. Log in, check that users are kept apart, and create the Now Spinning user

**Log in from the Mac:**

```bash
# Mac
ssh pi@<pi-ip>
```

The prompt should start with `pi@`.

**Check that users are kept apart.** Each line should print what its comment says:

```bash
# Pi
sudo stat -c '%A %U %n' /home/*                      # drwx------ for /home/unifi-mcp and /home/pi
sudo -l | grep -o use_pty                            # use_pty
```

- **If a home folder shows anything other than `drwx------`,** other users can reach files
  inside it. Close it with `sudo chmod 700 /home/<name>`.
- **If the last line prints nothing,** add the setting with
  `echo 'Defaults use_pty' | sudo tee /etc/sudoers.d/use-pty`. It stops a program in another
  user's shell from typing into your terminal. Newer versions of `sudo` turn it on without
  listing it, so the line can print nothing when the setting is already on. Adding it again
  does no harm.

**Record this in the Pi setup guide** if you changed either one.

**Create the Now Spinning user.** It has no password and no login shell, and it isn't in the
`sudo` group. The `audio` group lets it hear the Blackjack:

```bash
# Pi
sudo adduser --system --group --home /var/lib/now-spinning now-spinning
sudo usermod -aG audio now-spinning
sudo chmod 700 /var/lib/now-spinning
```

**Open a shell as that user.** Steps 8 and 10 run their commands there:

```bash
# Pi
sudo -H -u now-spinning bash
cd                                 # to its home, /var/lib/now-spinning
```

The prompt now starts with `now-spinning@`. Type `exit` to return to `pi`.
From that shell, check that it really can't reach the UniFi files or use `sudo`:

```bash
# Pi (now-spinning)
find /home/unifi-mcp /home/pi -type f -readable 2>/dev/null | head -5   # prints nothing
ls /home/unifi-mcp                 # Permission denied
sudo -n true                       # "a password is required" or "not in the sudoers file"
exit
```

The first line lists the files this user can read in those two homes, in any folder it can
open, whatever the files are called. A home it can pass through but not open (`drwx--x--x`)
hides its files from this check. That's why the folder check above must show `drwx------`.

If the first line prints a path, or either of the others succeeds, stop and fix that before
running anything else as this user.

---

## 4. System updates (Pi)

System updates are covered by the Pi setup guide, under "Upgrades and maintenance". It also says
whether automatic updates are on. Don't change that from here.

**Before installing Now Spinning,** run that guide's Pi OS update, then check the board's firmware, which
the guide has no steps for:

```bash
# Pi
sudo rpi-eeprom-update            # shows whether the board's firmware is current
sudo rpi-eeprom-update -a         # only if the line above says an update is available
sudo reboot
```

**Record this in the Pi setup guide** if you updated the firmware.

Wait a minute and SSH in again. Then check the clock, since recognition and logs rely on it:

```bash
# Pi
timedatectl          # "System clock synchronized: yes" and your time zone
```

**After any later update or restart,** once step 12 is done, check that Now Spinning came back with
`systemctl status now-spinning`.

---

## 5. Power, temperature and the card's lifespan (Pi)

**Power (Phase 0 check 1c).** The Blackjack runs on USB power from the Pi. The Pi 5 only allows
its full 1.6 A of USB current when it recognises a 5 A supply.

```bash
# Pi
vcgencmd get_throttled            # 0x0 = no under-voltage or throttling, ever, since boot
od -An -tu4 --endian=big /proc/device-tree/chosen/power/max_current   # 5000 = a 5 A supply
```

If `max_current` isn't 5000, the Pi didn't recognise the supply as 5 A. Check that you're using
the kit's supply, not a phone charger. If you're sure the label says **5 V / 5 A**, you can add
`usb_max_current_enable=1` on its own line at the end of `/boot/firmware/config.txt` and reboot.
Never do that with a weaker supply: the Pi would draw more than the supply can give.
**Record this in the Pi setup guide** if you add that line.

**Temperature.**

```bash
# Pi
vcgencmd measure_temp             # resting in the cabinet: well under 60 °C is fine
```

Check it again after the Pi has been listening for an hour with the cabinet door closed. If it's
above 70 °C, connect the case fan or give the cabinet more air.

**Keep the system log on the card, with a size cap.** This Pi holds credentials, so the record
of who logged in over SSH has to survive a reboot:

```bash
# Pi
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=persistent\nSystemMaxUse=64M\n' | sudo tee /etc/systemd/journald.conf.d/now-spinning.conf
sudo systemctl restart systemd-journald
```

An earlier version of this guide kept logs in memory (`Storage=volatile`), which lost them at
each reboot. If you ran that step, this one replaces it: it writes the same file.

**Plug the Pi into an outlet that stays on,** not a switched strip that cuts with the
receiver. Cutting power while the Pi is writing can corrupt the card. To turn it off on
purpose, run `sudo poweroff` and wait for the green light to stop flashing before pulling the
plug.

---

## 6. Connect and set up the Blackjack

**On the Blackjack, before you plug anything in** (the spec's settings table):

| Control | Setting |
|---|---|
| Inputs 1 and 2: LINE / HI-Z | **LINE** (button out) |
| Inputs 1 and 2: GAIN | **U** (unity), both the same |
| PHANTOM | **Off** (light off) |
| TO MON, MONITOR, PHONES | Minimum |

**Cables:**
- White RCA → AV7703 **ZONE2 PRE OUT L**; white-banded 1/4" plug → Blackjack **input 1**.
- Red RCA → **ZONE2 PRE OUT R**; red-banded 1/4" plug → **input 2**.
- USB-B → Blackjack; USB-A → one of the Pi's **black** USB 2.0 ports.

The Blackjack's POWER and USB lights should come on.

**Check the Pi sees it (Phase 0 check 1b):**

```bash
# Pi
sudo apt install -y alsa-utils sox netcat-openbsd   # nc is used from step 7
lsusb                              # a line naming Mackie or LOUD
arecord -l                         # "card N: <Name> [...]": note the short name before the bracket
sudo dmesg | grep -iE "over-current|undervolt"    # should print nothing
```

In the commands below, `<card>` is that short name. On this Pi it is `Blackjack`
(`card 2: Blackjack [Onyx Blackjack]`). Using the name rather than the number matters, because
the number can change between boots.

---

## 7. Set the levels (Phase 0 check 1)

**On the AV7703** (once): General → ZONE2 Setup → Volume Level → **60**. Leave Bass, Treble,
Lch and Rch Level at 0 dB, High Pass Filter off and Channel on Stereo. Volume Limit and Power On
Volume turn grey: that is how you can tell the level is fixed. On this receiver, 60 with GAIN at
U put the loudest passage at −13 dBFS (2026-11-25). Each step is 1 dB.

Setting the level doesn't turn the zone on. Turn on Zone 2 with **Phono** as its source, from
the remote's zone button, the Marantz app, or the Pi (the receiver's address is in step 9):

```bash
# Pi
printf 'Z2ON\r'    | nc -w 2 <receiver-ip> 23
printf 'Z2PHONO\r' | nc -w 2 <receiver-ip> 23
```

If these time out, see step 9: the receiver needs Network Control set to Always On, and a
firewall rule if it's on a different network from the Pi. The front panel shows MULTI ZONE, and a second line with Zone 2's name and Phono. Put on the
loudest record you own.

**Watch a live meter on the Pi:**

```bash
# Pi
arecord -D plughw:CARD=<card>,DEV=0 -f cd -V stereo /dev/null      # Ctrl-C to stop
```

The meter is a line of text with a bar and a percentage for each channel. The percentage is the
peak as a share of full scale: 25% is about −12 dBFS, 50% about −6, 100% is clipping. A very
quiet signal still reads `+00%|00%+`: on the bench (2026-11-25), a clip whose loudest moment was
−38 dBFS by `sox` showed `00%` on the meter, which samples moment to moment and can miss a
single click. Step 7's `sox` check below tells the two apart: `-inf` is silence, a
number is a quiet signal.

- **Aim for peaks around −12 dBFS on the loudest passages:** the bars reach roughly a quarter of
  the scale, and never the end. Anywhere from −15 to −10 is fine.
- The Blackjack's **SIG/OL lights must never turn red.** If they do, lower Zone 2's fixed level.
- **Adjust with Zone 2's level only**, leaving GAIN at U. Each step on the receiver is 1 dB, so a
  peak of −18 needs about 6 more.
- **Write down the final Zone 2 level and the GAIN knob positions.** A bumped knob is the most
  likely reason recognition gets worse months from now.

**Record a sample, measure it and listen to it.** Measure on a loud, dense passage: a surface
click can read as the peak of a quiet clip.

```bash
# Pi
arecord -D plughw:CARD=<card>,DEV=0 -f cd -d 15 ~/level-test.wav
sox ~/level-test.wav -n stats 2>&1 | grep -E "Pk lev dB|RMS lev dB"
```

```bash
# Mac: copy it over and play it
scp pi@<pi-ip>:level-test.wav ~/Desktop/
```

`Pk lev dB` is the peak, first for both channels together, then left, then right. The `scp`
runs on the Mac, not the Pi: on the Pi it tries to log in to itself and is refused.

It should sound like the record, with no buzz or hum between tracks. If there's hum, move the
cable away from power cords. If one side is silent, check the L/R cables.

---

## 8. Test Shazam on your records (Phase 0 checks 2, 3 and 8)

`shazamio` is an unofficial client, so everything in this step runs as `now-spinning`, never
as `pi`. Open that user's shell first, **on its own**:

```bash
# Pi
sudo -H -u now-spinning bash
cd
```

Paste nothing else until the prompt starts with `now-spinning@`. If you paste the
switch and the installs as one block and the switch fails (`sudo: unknown user now-spinning`
means step 3 was skipped), the installs run as `pi`. If that happens, remove what they put in
`pi`'s home, create the user (step 3), and start this step again:

```bash
# Pi (as pi)
rm -rf ~/ns-test ~/.cache/uv ~/.local/share/uv ~/try-shazam.py
rm -f ~/.local/bin/uv ~/.local/bin/uvx ~/.local/bin/env ~/.local/bin/env.fish
sed -i '/\.local\/bin\/env/d' ~/.profile ~/.bashrc     # the lines the uv installer added
```

**Install a test environment.** It uses `uv` and Python 3.13. Both install into this user's
home only, and they are for these tests only: step 11 deletes them. The real listener gets a
separate copy that root owns, so nothing this user can change is ever run by root.

```bash
# Pi (now-spinning)
curl -LsSf https://astral.sh/uv/install.sh | sh
~/.local/bin/uv venv --python 3.13 ~/ns-test
~/.local/bin/uv pip install --python ~/ns-test/bin/python shazamio
~/ns-test/bin/python --version    # write this down: Phase 0 check 8
```

**Check 8.** Note the Python version, and whether `uv` downloaded ready-made packages or started
building `shazamio-core` from Rust source. If it built, or failed, that package has no
ready-made build for this Python on the Pi. Phase 4 then pins a Python version that has one, so
record it either way.

**A small test script:**

```bash
# Pi (now-spinning)
cat > ~/try-shazam.py <<'EOF'
import asyncio, sys
from shazamio import Shazam

async def main(path):
    out = await Shazam().recognize(path)
    track = out.get("track")
    if not track:
        print("no match")
        return
    album = next((m["text"] for s in track.get("sections", []) for m in s.get("metadata", [])
                  if m.get("title") == "Album"), "")
    print(f'{track.get("subtitle")} | {track.get("title")} | {album}')
    if len(sys.argv) > 2:                       # optional: save the whole response
        import json
        json.dump(out, open(sys.argv[2], "w"), indent=1)

asyncio.run(main(sys.argv[1]))
EOF
```

**Run it with a record playing.** If it can't open the audio device, the `audio` group hasn't
taken effect in this shell: `exit` and open the shell again.

```bash
# Pi (now-spinning): record 10 seconds, then identify it
arecord -q -D plughw:CARD=<card>,DEV=0 -f cd -d 10 /tmp/clip.wav && ~/ns-test/bin/python ~/try-shazam.py /tmp/clip.wav
```

It prints `artist | title | album`, or `no match`. A few lines about an "Unclosed client
session" follow: `shazamio` leaves its connection open when the script ends. They're harmless
here (Phase 4's listener closes it). Add `2>/dev/null` to hide them, and drop it again if a run
prints nothing at all.

Repeat for **ten records**: an old pressing, a live album, an album with no gaps between tracks,
a 45, and something obscure. For each one, write down:
- whether it matched, and after how many tries
- **exactly** what Shazam called the artist and the title (the spec's lookup rules have to cope
  with these spellings)

| # | Record | Matched? | Shazam's artist | Shazam's title |
|---|---|---|---|---|
| 1 | | | | |

**Save one complete response.** Phase 4 needs to see every field Shazam returns. For one record
that matched, add a file name to the command and copy the file to your Mac:

```bash
# Pi (now-spinning): saved in /tmp, because pi can't read this user's home
~/ns-test/bin/python ~/try-shazam.py /tmp/clip.wav /tmp/shazam-sample.json
```
```bash
# Mac
scp pi@<pi-ip>:/tmp/shazam-sample.json ~/Desktop/
```

Attach it to issue #688. It names the song you were playing and nothing else about you.

**Check 3 (run-out groove).** At the end of a side, leave the needle in the run-out groove for a
minute while the meter from step 7 runs. Note what the meter shows: the clicks may never drop
low enough to count as silence.

**Check 7 (what goes to Shazam)** is answered in Phase 4 from `shazamio`'s source code. Nothing
to do here.

---

## 9. The receiver over the network (Phase 0 checks 6 and 6b)

On the AV7703: Network → Network Control → **Always On**, so the receiver answers while in
standby. Find its IP address in its Network Information menu, or in the router's device list,
and give it a fixed address in UniFi.

**If the receiver is on a different network from the Pi** (the IoT VLAN, say), the commands
below time out until a firewall rule lets the Pi's address reach it. The UniFi MCP can tell you
which network the receiver is on. Note what you find, and any rule you add, on #688.

```bash
# Pi: ask the main zone which input it's on (expect "SIPHONO" while the turntable is selected)
printf 'SI?\r' | nc -w 2 <receiver-ip> 23
```

If that prints nothing while a control app (Home Assistant, the Marantz app) is connected, the
receiver accepts one telnet client at a time. Note it for check 6; the listener will use the
receiver's HTTP control instead.

**Check 6b: can the Pi control Zone 2?** The listener needs all of these. They are the standard
Denon/Marantz control commands; write down each reply, including any that prints nothing.

```bash
# Pi: one at a time, with a record playing on Phono in the main zone
printf 'ZM?\r'     | nc -w 2 <receiver-ip> 23     # main zone power: expect ZMON
printf 'Z2?\r'     | nc -w 2 <receiver-ip> 23     # Zone 2 status: power, source, volume
printf 'Z2ON\r'    | nc -w 2 <receiver-ip> 23     # turn Zone 2 on (the front panel shows it)
printf 'Z2PHONO\r' | nc -w 2 <receiver-ip> 23     # set Zone 2's source to Phono
printf 'Z2?\r'     | nc -w 2 <receiver-ip> 23     # confirm: Z2ON and Z2PHONO
printf 'Z2OFF\r'   | nc -w 2 <receiver-ip> 23     # turn Zone 2 off again
```

While Zone 2 is on Phono, the level meter from step 7 should show the record. The main zone
must keep playing throughout; if any command interrupts it, note which.

---

## 10. The Apple TV (Phase 0 checks 4 and 5)

The picture on the TV will come from a tvOS app on the Apple TV. The app can't put itself on
screen, so the Pi has to wake the Apple TV and bring the app forward for every record. These two
checks find out whether that works. Both are required.

**Check 4: does waking the Apple TV steal the receiver's input?**

1. Put the receiver on Phono with a record playing. Let the Apple TV go to sleep (hold the TV
   button on the remote → Sleep).
2. Wake the Apple TV with its remote.
3. Did the receiver switch away from Phono, so the record stopped?

If it did, HDMI control (CEC) is doing it. Turn it off in one of two places, then repeat the test
and write down which you chose:
- Apple TV: Settings → Remotes and Devices → Control TVs and Receivers → Off. The Apple TV remote
  then no longer turns the TV on or changes the volume.
- Or the AV7703: its HDMI Control setting → Off.

**Check 5: can the Pi put an app on the Apple TV's screen?**

On the Apple TV first: Settings → AirPlay and HomeKit → Allow Access → "Anyone on the Same
Network", so the Pi can pair.

Run these as `now-spinning`. `atvremote` saves the pairing in the home of the user that ran
it, and the listener will run as this user.

```bash
# Pi (now-spinning)
~/.local/bin/uv pip install --python ~/ns-test/bin/python pyatv
~/ns-test/bin/atvremote scan                                   # find the Apple TV; copy its Identifier
~/ns-test/bin/atvremote --id <identifier> --protocol companion pair   # type the PIN the TV shows
~/ns-test/bin/atvremote --id <identifier> --protocol airplay pair     # and again
```

**If `scan` finds nothing,** the Apple TV may be on a different network from the Pi: device
discovery doesn't cross VLANs.
- Give the Apple TV a fixed address in UniFi, then scan that address:
  `~/ns-test/bin/atvremote --scan-hosts <apple-tv-ip> scan`.
- If that finds it, add `--scan-hosts <apple-tv-ip>` to **every** `atvremote` command in this
  step, straight after `atvremote`. Each command looks the Apple TV up again, so `pair` and the
  rest fail without it.
- If that also finds nothing, a firewall rule is blocking the Pi's address.

Note the Apple TV's network, and any rule you add, on #688.

Then try each of these and write down what happened. If a command isn't recognised, run
`~/ns-test/bin/atvremote commands` to see the names your version uses.

```bash
# Pi (now-spinning)
~/ns-test/bin/atvremote --id <identifier> power_state          # on or off?
~/ns-test/bin/atvremote --id <identifier> app_list             # the installed apps and their identifiers
~/ns-test/bin/atvremote --id <identifier> launch_app=com.apple.TVMusic    # does Music open?
~/ns-test/bin/atvremote --id <identifier> playing              # says what is playing, if anything
~/ns-test/bin/atvremote --id <identifier> app                  # which app is in front
```

Three situations matter. Test each with the receiver on Phono:

| Start from | Run | Write down |
|---|---|---|
| Apple TV asleep | `turn_on`, then `launch_app=com.apple.TVMusic` | Did it wake? Did Music open? Did the receiver stay on Phono? |
| Music open, screensaver showing | `launch_app=com.apple.TVMusic` | Did the screensaver go away? If not, try `turn_on`, then `menu`, and note which worked. |
| A film playing | `playing` | Does it report that something is playing? (The listener uses this to know not to interrupt.) |

## 11. Record the results

Add one line per check to the spec's **Revision History**, with the date: the Zone 2 level and
gain positions, the ten-record table, the run-out finding, the Python version, the Apple TV
results from step 10, and the answers to checks 6 and 6b. That's what Phase 4 is designed
against. Tick the same items off on issue #688.

Then delete the test files, including the test copy of `uv` and its Python. Keep only the
Apple TV pairing (`~/.pyatv.conf`), which the listener uses:

```bash
# Pi (now-spinning): full paths, so a slip into pi's shell can't delete pi's own files
cd /var/lib/now-spinning
rm -rf /var/lib/now-spinning/ns-test /var/lib/now-spinning/try-shazam.py
rm -rf /var/lib/now-spinning/.local /var/lib/now-spinning/.cache
rm -f /tmp/clip.wav /tmp/shazam-sample.json
ls -A /var/lib/now-spinning        # .pyatv.conf; a leftover .profile or .config is harmless
```
```bash
# Pi
rm -f ~/level-test.wav
```

---

## 12. Installing the listener (Phase 4)

This step installs the listener: Zone 2 follows Phono, the receiver goes back to the Apple TV
input after records, the TV and Apple TV wake when a record starts, a health check-in every 5
minutes (**Phase 4a**, #696, on the Pi since 2026-11-27), and song recognition with Shazam, so the
Now Spinning page shows what's playing (**Phase 4b**). A Pi that already runs 4a gets 4b as an
update: see "Adding song recognition (4b)" below. What it does and why:
`now-spinning/pi/README.md` and the spec's §Pi listener.

Everything here runs as `pi`. The listener itself runs as `now-spinning`, from code root owns:
- the code in `/opt/now-spinning/app` and its Python environment in `/opt/now-spinning/venv`,
  owned by root, built from the committed lock file by a pinned, root-owned `uv` and the system's
  Python 3.13, with nothing compiled (`--frozen --no-build`). Root never runs anything from
  `/var/lib/now-spinning`.
- its settings in `/etc/now-spinning/env`, readable by root only. systemd reads them before it
  starts the service.
- the Apple TV pairing from step 10, which stays in `/var/lib/now-spinning`.

**Before you start:** the `now-spinning` user must already exist (§3) and the Apple TV must be
paired as that user (§10). `install.sh` stops and says so if the user is missing; it never creates
it.

**1. Get the code.** The repository is public, so no login is needed. This only downloads files;
nothing runs.

```bash
# Pi
sudo apt install -y git                      # if `git` isn't there yet
git clone --depth 1 https://github.com/mmorper/concerts.git ~/concerts
```

**2. Install.** It installs `libportaudio2` if it's missing, puts a pinned `uv` in
`/usr/local/bin` (checked against its published checksum), builds the environment, installs the
service and creates `/etc/now-spinning/env` from the template. It doesn't start anything.

```bash
# Pi
cd ~/concerts/now-spinning/pi && sudo ./install.sh
```

**3. Fill in the settings.** `sudo nano /etc/now-spinning/env`. The addresses are already filled
in. Three values aren't, because the repository is public:
- `NS_INGEST_TOKEN`: from 1Password, "Now Spinning ingest token".
- `NS_APPLE_TV_ID`: the Apple TV's identifier from step 10. To read it again:
  `sudo -u now-spinning -H /opt/now-spinning/venv/bin/atvremote --scan-hosts 192.168.1.111 scan`
  and copy the first identifier under "Family Room".
- `NS_TV_MAC`: the TV's MAC address. With the TV on: `ip neigh show 192.168.1.231`, the value
  after `lladdr`.

The Apple TV's identifier and the TV's MAC address are also kept in 1Password.
`NS_APP_BUNDLE_ID` comes set to the Now Spinning tvOS app (`org.morperhaus.nowspinning`) in a new
settings file. `install.sh` never overwrites an existing one, so a Pi installed before 2026-11-27
still says `com.apple.TVMusic` (Music). To change it:
`sudo sed -i 's/^NS_APP_BUNDLE_ID=.*/NS_APP_BUNDLE_ID=org.morperhaus.nowspinning/' /etc/now-spinning/env`,
then `sudo systemctl restart now-spinning`. To check the app's ID on the Apple TV:
`sudo -u now-spinning -H /opt/now-spinning/venv/bin/atvremote --scan-hosts 192.168.1.111 --id <NS_APPLE_TV_ID> app_list | tr ',' '\n' | grep -i spin`

**4. Check it before it controls anything.** With a record playing on Phono, this reads the receiver
once, one second of audio and one 12-second clip through Shazam, prints them and exits, as the
`now-spinning` user with the real settings. If the service is already running (an update, or a
re-check later), stop it first with `sudo systemctl stop now-spinning`, since it holds the
Blackjack, and start it again afterwards with `sudo systemctl start now-spinning`:

```bash
# Pi
sudo systemd-run --pipe --wait --quiet -p User=now-spinning -p SupplementaryGroups=audio \
  -p EnvironmentFile=/etc/now-spinning/env -p WorkingDirectory=/opt/now-spinning/app \
  -p Environment=HOME=/var/lib/now-spinning \
  /opt/now-spinning/venv/bin/python -m now_spinning --check
```

Expect a `ReceiverStatus(...)` line, a dBFS reading and a `shazam:` line naming the record.
`shazam: answered, no match` means Shazam works but didn't know the clip (or nothing was playing);
`shazam: failed (…)` means it couldn't be reached. `no complete reply` means the receiver
didn't answer (step 9's notes apply); `no input device` means the Blackjack isn't seen (step 6).

Optional: the same command with `--dry-run` instead of `--check` runs everything but only logs
what it would do. It opens the Blackjack too, so stop the service first, as above. Put a record on and watch; Ctrl-C to stop.

**5. Start it.**

```bash
# Pi
sudo systemctl enable --now now-spinning
journalctl -u now-spinning -f               # its log; Ctrl-C to stop watching
```

Within 5 minutes the page's `#debug` panel shows the listener online, with song recognition
`ok` (`off` if `NS_RECOGNIZER=off`).

**6. Check it on the equipment** (Phase 4a's part of #697). Tick each on #697:
- [ ] Main zone to Phono → Zone 2 turns on within about 5 seconds (MULTI ZONE on the display).
- [ ] Main zone back to the Apple TV → Zone 2 turns off.
- [ ] Record playing, TV off, Apple TV asleep → the TV comes on and Music is in front; the record
  keeps playing.
- [ ] A film playing on the Apple TV, then Phono and a record → the film isn't interrupted.
- [ ] Needle lifted at the end of a side → about 18 minutes later (3 to call it stopped, then 15)
  the receiver goes to standby on the Apple TV input, and the Apple TV remote brings everything up.
- [ ] Needle left in the run-out → nothing at 18 minutes; about 63 minutes later the same return.
- [ ] Receiver turned off with its remote while on Phono → within a few seconds it is set to the
  Apple TV input and stays in standby.
- [ ] A side longer than 15 minutes plays through without anything switching.

**What Now Spinning adds to the shared Pi:** the `now-spinning` user (step 3) and service,
`/usr/local/bin/uv` (pinned), `/usr/local/bin/now-spinning-learn`, `/opt/now-spinning`, `/etc/now-spinning`, `/var/lib/now-spinning`, the
code in `~/concerts`, and the packages `libportaudio2`, `git` and (step 6) `alsa-utils`, `sox` and
`netcat-openbsd`. The Pi setup guide points here for this list, so keep it current.

**Adding song recognition (4b) to a Pi that runs 4a.** Run the update below; nothing else is needed,
since recognition is on unless `/etc/now-spinning/env` says `NS_RECOGNIZER=off`. Then:
1. Put a record on and run step 4's check: the `shazam:` line should name it.
2. Within 5 minutes the `#debug` panel shows song recognition **`ok`** and version `pi-0.8.0`.
3. With the page open (`#debug` too), run the "Acceptance: the listener" checks on #697: the screen
   changes within about 30 seconds of the needle landing, keeps the last song through a side flip,
   goes idle 3 minutes after the needle is lifted, and recovers by itself after the Pi's power is
   pulled.
4. To turn recognition off again without a code change: add `NS_RECOGNIZER=off` to
   `/etc/now-spinning/env`, then `sudo systemctl restart now-spinning`.

The service's log (`journalctl -u now-spinning`) names what the listener does (`event: track`,
`event: gap`), never the songs: the Pi keeps no play history. (The Worker keeps a private play log
for the annual recap; see [the recap spec](specs/implemented/global-now-spinning-recap.md).) Only the tools you run by hand
(`--check`, `--wav`, `--dry-run`) print song names, on your screen.

**Updating, on purpose.** Pull, re-run the installer, which rebuilds from the lock file and
restarts the service:

```bash
# Pi
cd ~/concerts && git pull && cd now-spinning/pi && sudo ./install.sh
```

**Discogs goes through the Pi** (version `pi-0.6.0` on). It needs no setup: after the update the
journal says `relay: connected`, and `/health` says `"relay": true`. While the Pi is off or can't
connect, the screens keep working, but the shelf isn't refreshed, no new record is offered, and "Add
it" fails and can be tried again later.

**Teaching it a record Shazam doesn't know** (version `pi-0.8.0` on). The number is the one in the
record's address on Discogs (`discogs.com/release/1234567-…`):

```bash
# Pi
sudo now-spinning-learn 1234567            # the sides it hasn't learned; add letters for only those: 1234567 C
```

Then play each side it names, in that order, from its start to its end, and lift the needle for half a
minute after each. Nothing stops meanwhile and the terminal can be closed. `sudo now-spinning-learn` alone
says what is learned and what it's waiting for. A side isn't learned if its length doesn't
fit Discogs' listing, or if it's one already learned or a record Shazam knows under other names. It
says so: play the right one. It can't
tell two sides of about the same length apart if Shazam knows neither, so if you played the wrong one,
ask for that side again by its letter and play it. If two were learned as each other, ask for both: `1234567 B C`. After 12 hours it stops waiting; `--cancel` stops it sooner. From
then on those songs are named on the Pi, without asking Shazam (`NS_RECOGNIZER=off` turns this off too). To forget a side, delete its file in
`/var/lib/now-spinning/learned`.

**Stopping it.** `sudo systemctl disable --now now-spinning`. Zone 2 then stays as it is; switch
it off from the Marantz app if needed.

**Rotating the ingest token.** Generate a new one (`openssl rand -hex 32`), set it on the Worker
(`npx wrangler secret put NOW_SPINNING_INGEST_TOKEN` in `workers/now-spinning`), put it in
`/etc/now-spinning/env` and 1Password, then `sudo systemctl restart now-spinning`. Until both
match, the check-in fails and the panel shows the listener offline. Also in
[`SECRETS.md`](SECRETS.md).

Building and installing the tvOS app is done on the Mac, not the Pi: see issue #701.

---

## The names on screen

The screen speaks as the household: "We've heard this one live 5 times." When some of those
nights were only one of you, a second line says so, and those nights are marked in the list:

```
We've heard this one live 5 times.
3 together, 1 just <your name>, 1 just <her name>.
```

A song only one of you heard never says "we": it reads "<name> has heard this one live 2 times."
Who was at each show comes from the sheet's "who" column, by way of `attendedBy` in
`concerts.json`. Shows that haven't happened yet are never counted.

The two names are not in the repository, which is public. They are two secrets on the Worker.
Until you set them, the screen says "just one of us" and "One of us has heard…", which is
correct but doesn't say who.

```bash
# Mac
cd workers/now-spinning
npx wrangler secret put NOW_SPINNING_NAME_ME      # your first name, typed at the prompt
npx wrangler secret put NOW_SPINNING_NAME_WIFE    # her first name, typed at the prompt
```

- Type each name at the prompt, never on the command line, and don't put them in
  `wrangler.toml`: that file is committed.
- A deploy doesn't touch secrets, so this is done once. The next song uses the names; nothing
  needs restarting, and the tvOS app and the Pi need no change. The song on screen at that
  moment keeps its old wording until the next one.
- To go back to "one of us": `npx wrangler secret delete NOW_SPINNING_NAME_ME` (and `_WIFE`).
- Set both. With only one set, a line that needs both names falls back to "just one of us".
- A name is shown as typed, trimmed to 24 characters.
- For local runs, add the same two lines to `workers/now-spinning/.dev.vars` (gitignored).

The names reach only a display that holds the display token (the TV, and a browser you have
given the token). The How It Works page on the public site runs the same lookup in the
visitor's browser without the secrets, so it always says "one of us".

Also in [`SECRETS.md`](SECRETS.md).

---

## When something isn't right: find where the problem is

The web page and the tvOS app show the same thing from the same source. Open the page on a
laptop or phone and compare it with the TV. That tells you which part to look at.

**Open the page with its diagnostics panel:**

```
https://concerts.morperhaus.org/now-spinning#debug
```

The first time on a device, give it the display token once:
`https://concerts.morperhaus.org/now-spinning#token=<display token>&debug`. The page keeps the
token on that device and takes it out of the address straight away. After that, `#debug` alone
is enough.

The panel shows:
- **Connection:**
  - It shows `live`, `reconnecting`, or `reconnecting · polling every 10 s`.
  - It also shows how long ago the last message and the last heartbeat `pong` arrived.
  - It can also say `token refused`, `no token`, or `Worker not configured (503)`.
  - A `last drop: no heartbeat` line means the network dropped the connection without saying
    so. The page noticed within a minute and reconnected.
- **Listener:** online or last seen, song recognition, receiver, Apple TV, and the listener's
  version.
- **State:** the contract version, what is on screen (with `faded`, `black` or `mirrored`),
  and the raw state exactly as the Worker sent it.

| The web page shows | The TV shows | The problem is in | Look at |
|---|---|---|---|
| The right song | Nothing, or the screensaver | Waking the Apple TV, or the app isn't open | The panel's Apple TV line. Open the app by hand: if it then shows the song, the waking step failed (step 10's commands test it). |
| The right song | The wrong song, or an old one | The tvOS app | Quit and reopen the app. If that fixes it, the app lost its connection and didn't recover; note it on the epic (#687). |
| The right song | The app won't open at all | The app's signing has expired (about a year after it was installed) | Run it from Xcode again to reinstall it (#701). Set the next reminder. |
| The right song | The app, but garbled or cut off | The tvOS app | Compare with the page. The app may be older than a newer screen type; rebuild and reinstall it (#701). |
| Idle while a record plays | Idle | The Pi listener | The panel's listener lines. Offline: is the Pi powered and on the network? Online but not identifying: is Zone 2 on Phono, and does the meter in step 7 move? |
| "Can't reach the receiver. Turn on Multi Zone by hand." | The same | The AV7703 isn't answering over the network, so the listener can't turn Zone 2 on and hears nothing. The notice can take five minutes to appear, and to clear. | Turn on MULTI ZONE with Phono as its source, and songs show again. If the receiver stopped answering before you chose Phono, the listener won't wake the TV or return the receiver to the Apple TV input either, so do those by hand. Then check that the receiver has power and its usual address, and try step 9's commands. If it connects but answers nothing, as on 2026-12-25, try unplugging it for a minute. |
| "Listening…" that never resolves | The same | Song recognition | The panel's recognition line. If it says failing, Shazam is refusing or unreachable. If it says ok, Shazam doesn't know this record. Once one song has matched a record in your Discogs collection, the screen keeps that record's sleeve up and says "Unknown song" instead. To have its songs named, teach it the record (step 12). |
| The right song, wrong history | The same | The Worker's lookup, or the archive data | The raw state in the panel. Note the artist and title Shazam sent and open an issue. |
| "The archive isn't answering right now." | The same | The index file | It is rebuilt on every site deploy. Check the latest deploy succeeded. |
| "Can't match this artist to the archive." | The same | Nothing is broken. The artist's name can't be looked up in the archive, such as one Shazam gave in Chinese characters. | If one artist always does this, open an issue with the name Shazam sent. |
| Nothing loads, or the panel says reconnecting | Anything | The Worker, or your network | Other pages on the site. The Cloudflare dashboard for the Worker. |
| The panel says `reconnecting · polling every 10 s`, and songs still change | Anything | The WebSocket only. The Worker itself is answering. | The Cloudflare dashboard for the Worker. Songs still reach the page, up to 10 seconds late. |
| The panel says `token refused` | Anything | The display token on this device is wrong, or it was rotated | Open the page once more with the current token (`#token=…&debug`). The TV needs it too: rebuild the app with the new `Secrets.xcconfig` (#701). |
| The panel says `Worker not configured (503)` | Idle | The Worker has no tokens yet, or one was deleted | Set both (`SECRETS.md`, #693). |

**Send a test song without playing a record.** This posts what the listener would, so it checks
everything from the Worker to the screen. Run it on the Mac and paste the ingest token at the
prompt: `read -s` keeps it off the screen and out of your shell history.

```bash
# Mac
read -rs NS_INGEST
curl -sS -X POST https://concerts.morperhaus.org/api/now-spinning \
  -H "Authorization: Bearer $NS_INGEST" -H 'Content-Type: application/json' \
  -d '{"event":"track","artist":"Depeche Mode","title":"Everything Counts (Remastered 2006)"}'
```

The open page, and the TV if the app is open, should change within a second or two. To clear
it, send `-d '{"event":"stopped"}'` the same way. Left alone, the screen goes idle by itself
after three minutes, because no listener is reporting.

On the Pi, once the listener is installed (step 12), these show what it is doing:

```bash
# Pi
systemctl status now-spinning        # running, or why not
journalctl -u now-spinning -n 50     # its last 50 log lines
```

A line starting `audio:` means the Blackjack stopped delivering sound: it's unplugged, or its USB
cable is loose. While that lasts the listener decides nothing on sound (it won't return the receiver
to the Apple TV input) and tries again every minute. `audio: readings are back` means it recovered.

## Troubleshooting the Pi setup

| Symptom | Likely cause | Fix |
|---|---|---|
| `ssh pi@<pi-ip>` times out | The Pi is off, or its address changed | Check its power, then its fixed address in UniFi against the Pi setup guide |
| `Permission denied (publickey)` | The Mac's key isn't the one on the Pi | Plug a keyboard and screen into the Pi and fix `~/.ssh/authorized_keys`. Don't reflash. |
| `atvremote scan` finds nothing | The Apple TV is on another network | Step 10: scan it by address |
| `arecord -l` lists no Blackjack | Cable, or not enough USB power | Try the other black USB port; run step 5's power check |
| Recording is silent | Zone 2 off, or its source isn't Phono | Turn Zone 2 on and select Phono |
| SIG/OL lights red | Too much level | Lower Zone 2's fixed level |
| Hum between tracks | Cable near a power cord | Re-route it; keep it short |
| `get_throttled` isn't `0x0` | Under-voltage at some point | Use the kit's supply; check the cable is seated |
| `nc` prints nothing from the receiver | Network Control is off, or another app holds the connection | Set Network Control to Always On; close other control apps and retry |
| Pi runs hot | Cooler fan not connected | Check the FAN plug; connect the case fan |
