/** The bash builtins: a name bash runs itself (no element, no file of the repo). */
export const SHELL_BUILTINS: readonly string[] = ('. : [ alias bg bind break builtin caller cd command compgen complete compopt'
  + ' continue declare dirs disown echo enable eval exec exit export false fc fg getopts hash help history jobs kill let'
  + ' local logout mapfile popd printf pushd pwd read readarray readonly return set shift shopt source suspend test times'
  + ' trap true type typeset ulimit umask unalias unset wait').split(' ');

/** The bash reserved words that are names (`{`, `[[` and `!` are no names). */
export const SHELL_RESERVED: readonly string[] = ('if then else elif fi case esac for select while until do done in function'
  + ' time coproc').split(' ');
