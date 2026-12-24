# Version Control

The Version Control page saves snapshots of your project as you work. Use it to keep a history of your drafts, undo a change you regret, or try out a different direction without losing your current work.

![Version Control: changed pages on the left, branches and saved versions on the right](images/version-control.png)

## Getting started

If you see **Git Not Initialized**, click **Initialize Git Repository** once. This turns on history for the project and saves your current work as the first version.

## Saving a version

1. The **Changes** list on the left shows every page you've added, edited, or deleted since your last saved version.
2. Tick the pages you want to include, or click **Select All**.
3. Type a short note describing what changed, such as "Finished chapter 3 draft".
4. Click **Commit**.

The refresh icon updates the list.

<!-- only: desktop -->
## Seeing what changed

Click the eye icon next to a page to compare it with the last version you saved:

- **Green lines starting with +** are text you added.
- **Red lines starting with -** are text you removed.
- **A red line followed by a green one** is text you edited: the old wording, then the new.
- **Lines with no colour** haven't changed. They help you find your place.

You can ignore the first few lines, which only name the file, and lines starting with `@@`, which say where in the page a change is. Click the book icon to show or hide this guide beside the changes.
<!-- /only -->

## Your history

**Commit History** lists your saved versions, newest first, with the date and your note.

To undo one of those changes, click **Revert** next to it. This adds a new version that reverses that change. Everything else stays as it is.

## Trying another direction (branches)

A branch is a separate copy of your project's history, useful for experimenting, such as an alternate ending.

- Click **+ New Branch**, give it a name, and you'll switch to it straight away.
- Click a branch name under **Branches** to switch to it.
- Save or reset your changes before switching.

## Sharing and backing up

If your project is connected to an online copy, such as one on GitHub:

- **Push** uploads your saved versions.
- **Pull** brings in changes made elsewhere, for example by a collaborator or on another computer.

You can turn on automatic pushing and pulling in **Settings → Collaboration**.

<!-- only: desktop -->
Verbweaver checks the online copy when you open this page, when you click the refresh icon, and every few minutes while the page is open. If there is something new, you'll see a message such as **3 new versions to pull**. Checking never changes your pages. The numbers on **Pull** and **Push** show how many versions are waiting in each direction.

### When you both changed the same page

**Pull** combines your changes with the new ones. If you both changed the same part of a page, Verbweaver asks which to keep, and nothing changes until you choose:

- **Keep mine** keeps your whole page and leaves out the other person's changes to it.
- **Use theirs** takes their whole page and leaves out your changes to it.
- **Combine in the Editor** lets you go through the differences and keep some of each.

To combine a page in the Editor:

1. Click **Continue**. A **Combining changes** box lists the pages that need your choices.
2. Click **Open in Editor** next to a page. For each place you both changed, you'll see **Your version** and **Their version**.
3. Click **Keep mine**, **Keep theirs** or **Keep both**. You can also edit the text yourself.
4. When the page is ready, click **Save and Go to Version Control**.
5. Once every page says **Ready**, click **Finish**.

Changed your mind? **Undo Pull** puts everything back as it was before you pulled. You can close Verbweaver and come back to this later.

### Notices while you work

A message appears above a page in the Editor and Viewer when someone else has changed it, or when you both changed the same parts. Its button takes you to Version Control. Verbweaver checks for this every few minutes while a page is open.

If automatic pull finds changes that clash with yours, a notification appears wherever you are in the app. Click **Resolve Now** to choose what to keep. Automatic pull and push wait until you do.
<!-- /only -->

<!-- only: desktop -->
### Projects in a folder from GitHub

If you create a project in a folder you cloned from GitHub, or in a folder inside one, Verbweaver uses that folder's existing history instead of starting a new one. Version Control lists only the pages in your project folder, and **Push** and **Pull** use the GitHub copy.
<!-- /only -->

## Starting over

**Reset** throws away every change since your last saved version, including newly added pages. This can't be undone, so use it with care.

## If Version Control shows an error

If Verbweaver can't read your project's history, a red message at the top of the page explains why, for example that Git isn't installed or that the folder belongs to another user account. Follow the advice in the message, then click the refresh icon.
<!-- only: desktop -->

If **Pull** or **Push** fails, the message says why and what to do. The most common ones:

- **Pull first, then push again:** the online copy has versions you don't have yet.
- **You have changes that are not committed yet:** save them with **Commit**, then pull again.
- **Git could not sign in:** check that Git is signed in on this computer.
<!-- /only -->

## Tips

- Save versions often with clear notes. It makes finding an old draft much easier.
- Shortcuts:
  - **Ctrl+Enter** (**⌘Enter** on Mac) saves a version.
  - **Ctrl+R** (**⌘R** on Mac) refreshes the list.
