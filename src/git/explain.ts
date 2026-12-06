// Turns the common ways git fails into one sentence and one thing to do about it. Everything else keeps
// git's own words (the whole output is in the console either way).

export interface Explanation {
  text: string;
  /** A button next to the message, and the command it runs (with the repository as its argument). */
  action?: { label: string; command: string };
}

const REMOTES = { label: 'Manage Remotes…', command: 'idemGit.manageRemotes' };

/** `output`: what the failed command wrote (stderr and stdout). */
export function explainFailure(output: string): Explanation | undefined {
  const m = (re: RegExp) => re.exec(output);
  let x: RegExpExecArray | null;

  if ((x = m(/Unable to create '(.*?)([^/\\']+\.lock)': File exists/)) || (x = m(/(?:^|\s)(\S*?)([^/\\\s']*\.lock)': File exists/))) {
    return { text: `Another Git process seems to be running in this repository (${x[2]} exists). Try again when it has finished; if none is running, delete the lock file ${x[1]}${x[2]}.` };
  }

  if (m(/Authentication failed|could not read (Username|Password)|terminal prompts disabled|HTTP Basic: Access denied|Invalid username or (password|token)|The requested URL returned error: 40[13]/i)) {
    return { text: 'Authentication failed. Check the user name and the password or token for the remote.', action: REMOTES };
  }

  if (m(/Permission denied \((publickey|password|keyboard-interactive)[^)]*\)|Host key verification failed/i)) {
    return {
      text: 'The remote did not accept the SSH connection. Check that your SSH key is loaded and registered with the server.',
      action: REMOTES,
    };
  }

  if ((x = m(/Could not resolve host:? (\S+)/i)) || (x = m(/Failed to connect to (\S+) port/i)) || (x = m(/connect to host (\S+) port/i))) {
    return {
      text: `Cannot reach ${x[1].replace(/[.:,]+$/, '')}. Check the network connection and the URL of the remote.`,
      action: REMOTES,
    };
  }

  if ((x = m(/repository '(.*?)' not found/i)) || (x = m(/'(.*?)' does not appear to be a git repository/i))) {
    return { text: `The remote repository ${x[1]} was not found. Check the URL of the remote and your access to it.`, action: REMOTES };
  }

  if (m(/Could not read from remote repository|unable to access '.*?'|Connection (timed out|refused|reset)|early EOF|The remote end hung up unexpectedly/i)) {
    return { text: 'The connection to the remote failed. Check the network connection and the URL of the remote.', action: REMOTES };
  }

  if (m(/\[rejected\].*\((non-fast-forward|fetch first)\)|Updates were rejected because/)) {
    return {
      text: 'The push was rejected: the remote branch has commits that the local branch lacks. Pull them, then push again.',
      action: { label: 'Pull…', command: 'idemGit.updateProject' },
    };
  }

  if (m(/untracked working tree files would be overwritten/i)) {
    const files = listedFiles(output);
    return { text: `Untracked ${files.length === 1 ? `file ${files[0]}` : 'files'} would be overwritten${files.length > 1 ? ` (${shortList(files)})` : ''}. Move or delete ${files.length === 1 ? 'it' : 'them'} first.` };
  }

  if ((x = m(/Entry '(.+?)' not uptodate\. Cannot merge/))) {
    // reset --keep: the commits that leave the branch changed a file that has local changes
    return {
      text: `Local changes to ${x[1]} are in the way. Commit, stash or discard them first.`,
      action: { label: 'Stash Changes…', command: 'idemGit.stash' },
    };
  }

  if (m(/Your local changes to the following files would be overwritten|Please commit your changes or stash them|You have unstaged changes|index contains uncommitted changes|Your index contains uncommitted changes/i)) {
    const files = listedFiles(output);
    return {
      text: `Local changes${files.length ? ` to ${files.length === 1 ? files[0] : shortList(files)}` : ''} are in the way. Commit, stash or discard them first.`,
      action: { label: 'Stash Changes…', command: 'idemGit.stash' },
    };
  }

  if (m(/You have not concluded your merge|You are in the middle of|(rebase|cherry-pick|revert|merge) is already in progress|It seems that there is already a rebase/i)) {
    return { text: 'Another Git operation (merge, rebase, cherry-pick or revert) is not finished in this repository. Continue or abort it first.' };
  }

  if (m(/You must edit all merge conflicts and then mark them as resolved/i)) {
    // asked to continue without conflicts in the list (those are told before git is asked): a rebase that
    // stopped to edit a commit and has uncommitted changes
    return { text: 'There are uncommitted changes, and the rebase cannot continue over them. Commit them (Amend in the Commit view adds them to the commit the rebase stopped at) or discard them, then continue.' };
  }

  if (m(/bad revision 'HEAD'|Failed to resolve 'HEAD' as a valid ref|src refspec \S+ does not match any|does not have any commits yet|ambiguous argument 'HEAD': unknown revision/i)) {
    return { text: 'The repository has no commits yet. Commit something first.' };
  }

  if (m(/Please tell me who you are|unable to auto-detect email address|empty ident name/i)) {
    return { text: 'Git does not know who you are. Set user.name and user.email (git config --global user.name "…", git config --global user.email "…").' };
  }

  if (m(/gpg failed to sign the data|unable to sign the tag|failed to sign the data/i)) {
    return { text: 'Signing failed. A passphrase cannot be asked for here: if the key needs one, unlock the key first (sign something in a terminal), then try again.' };
  }

  return undefined;
}

/** The files git lists (one per line, behind a tab) under a message such as "would be overwritten by merge:". */
function listedFiles(output: string): string[] {
  // only the lines right below the message: what follows may be the output of `git status` (after a failed
  // `stash pop`), which lists files behind a tab as well
  const lines = output.split('\n');
  const at = lines.findIndex(l => /would be overwritten|following files/i.test(l));

  const out: string[] = [];
  for (let i = at + 1; at >= 0 && i < lines.length && /^\t\S/.test(lines[i]); i++) {
    out.push(lines[i].trim());
  }

  return out;
}

function shortList(files: string[]): string {
  return files.length <= 3 ? files.join(', ') : `${files.slice(0, 3).join(', ')} and ${files.length - 3} more`;
}

/** Git's own words for a notification: at most three lines, the rest is in the console. */
export function brief(message: string): string {
  const lines = message.trim().split('\n').map(l => l.trim()).filter(Boolean);
  return lines.length <= 3 ? lines.join('\n') : `${lines.slice(0, 3).join('\n')} …`;
}
