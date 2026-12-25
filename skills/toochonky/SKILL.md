---
name: toochonky
description: Make a file fit a size limit, or find out what makes it big. Use when an upload, email, form, chat or repository refuses a file as too large; when the user names a target such as "under 2 MB" or "between 20 and 50 KB"; or when they ask to compress, shrink or slim down a PDF, PowerPoint, Word or Excel file, photo, screenshot, GIF, video, sound file or zip.
---

# toochonky

Gives back the same file just under a size limit, and compares the result with the original. Runs locally. Nothing is uploaded. Originals are never changed.

## Look first

```bash
npx --yes toochonky <file or folder> --json
```

`headline` says in one sentence what makes the file big, `parts` splits up its size, `big` lists the heaviest things inside. Tell the user when the cause is something they may want to remove themselves, such as an embedded video.

## Make it fit

```bash
npx --yes toochonky <file> <limit> --json
```

- Limits: `2mb`, `350kb`, `20-50kb` for a range, or `email` (18 MB), `discord` (20 MB), `github` (10 MB), `visa` (4 MB). Use `slim` when there is no limit, only a wish for a smaller file.
- The result is saved next to the original as `<name>-small.<ext>`. `--out <folder>` puts it elsewhere under its own name.
- `--together` makes the limit count for all files added up, for example for one email.
- `--to jpg`, `--to png` or `--to webp` changes the type of pictures. `--keep` forbids any change of type.
- Video and sound need ffmpeg on the computer.

## Read the answer

Each result has a `status`:

- `done`: it fits. `looks` says how it compares with the original. Pass that sentence on when it is anything other than "You will not see a difference" or "Looks exactly the same".
- `already`: it was small enough. Nothing was saved, use the original.
- `closest`: this is as small as it gets, and it is still over the limit. Say so. Suggest a higher limit, or splitting the file.
- `failed`: `code` and `message` say why.

If `checkPages` lists pages, ask the user to look at them before they send the file.

## Ask before you go on

- `signed`: shrinking breaks the digital signature. Only add `--anyway` when the user agrees, and remind them to keep the original.
- `restricted`: the author of the PDF has blocked changes. Only add `--anyway` when the user has the right to change it.
- `locked`: ask the user for the password and pass it with `--password`. The new file will have none, so mention that.

Exit codes: 0 everything fits, 1 something could not get small enough, 2 a file could not be read.
