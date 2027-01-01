# Mobile notifications

Get push alerts, Live Activities, and home-screen widgets on iOS and Android when agents finish, fail, or need your approval or input.

## Prerequisites

- Sign in to **T3 Connect** on both your phone and host machine (direct/Tailscale connections alone do not deliver background push notifications).
- Enable **Publish agent activity** in **Settings → Sharing & access** on the host.
- Enable **Device Notifications** in **Settings → Notifications** on mobile (Android requires Android 7.0+ and Google Play services).

## Live updates and widgets

- **Live progress**: Enable **Live Activity Updates** (iOS), **Agent Live Updates** (Android 16+, check **Live Update Settings** if missing), or **Ongoing Agent Activity** (older Android). Finished results stay visible for up to 15 minutes.
- **Silent live updates (Android 8+)**: Keep **Ongoing agent activity** on and disable **Agent alerts** in Android system notification settings.
- **iOS widget**: Add the **Agent Activity** widget to your Home Screen or Lock Screen (refreshes when you open T3; marks unfinished work stale after 10 minutes).

## Personally signed iPhone builds

An iPhone app you signed with your own Apple team gets its notifications straight from your server, without T3 Connect. It has no Live Activities or Agent Activity widget updates.

1. In your Apple developer account, create a key with **Apple Push Notifications service** enabled and download it. Put the `AuthKey_<key id>.p8` file, under its original name, in `~/.t3/userdata/secrets/` on the server, readable only by you.
2. In the iPhone app, open a thread, tap its title, and choose **Notify me**. Only the threads you choose notify you: when a reply arrives or fails, or when the thread needs your answer or approval. A reply's notification shows its first four lines, up to 170 characters; to keep them off a locked phone, set **Show Previews** to **When Unlocked** in iOS notification settings.

To notify yourself from a script on the server, run `t3 notify "Take out the bins" --title Reminder --open https://example.com`. A tap opens the link.

While you are using the T3 Code desktop app, your phone stays quiet. That means its window is focused and you used it in the last couple of minutes. A thread's notification waits and arrives after you leave, unless you read the thread first. `t3 notify` does not wait: it prints `silenced` instead of `sent`, so the script can try again.

## Notes

- Ordinary alerts are muted while the mobile app is in the foreground, though viewing a thread on another device does not silence your phone.
- Force-stopping T3 Code in Android system Settings pauses push delivery until you reopen the app.
