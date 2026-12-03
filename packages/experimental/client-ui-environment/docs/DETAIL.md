Enable **Environment** to run a Session's tool calls in a registered execution environment. Open the option at the right of the New Session row, which shows **Local machine** until an environment is chosen. The menu states where tool calls run now and lists the local machine and the registered environments.

Choosing an environment names it and lists its directories, starting at the Session's own local directory, so an environment that holds the same project at the same path is one click away. A directory row descends into it, **Parent directory** goes up, and the pinned row at the bottom records the directory the menu shows. A directory this environment does not have, or an environment the window cannot reach, is reported beside **Retry** and **Parent directory**, so there is always a way to an existing directory.

The project in this window does not move: the file tree, terminals, and diffs keep showing the checkout on the local machine, and the Session keeps its local directory. What changes is where tool calls execute. Files, shell commands, and searches then run in the chosen environment with that environment's filesystem and permissions. On a host where the command sandbox cannot start, shell commands run only with **Full access**.

The bundle brings everything the option needs: it adds the environments, connects to them over SSH, and runs the Session's tool calls in the chosen one. Each concrete `Host` entry of your SSH configuration, `~/.ssh/config`, becomes an environment named after it, so `Host dev` appears as **dev**. Each such host needs an SSH server, a POSIX shell, and a supported Node, and its host key must already be known, such as from one earlier `ssh` connection.

Only a person chooses the environment, in this option; the model cannot switch hosts by itself. Choose **Local machine** in the same menu to bring the Session's tool calls back; a Session that has already started and cannot change them says so instead, and a new Session can choose an environment.

**Plugins** has no card for this bundle: it is enabled in the profile's configuration.
