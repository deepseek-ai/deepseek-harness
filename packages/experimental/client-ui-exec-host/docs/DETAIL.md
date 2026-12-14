Enable **Host** to run a Session's tool calls on a registered execution host. Open the option at the right of the New Session row, which shows **Local machine** until a host is chosen. The menu states where tool calls run now and lists the local machine and the registered execution hosts.

Choosing an execution host closes the menu and opens the directory browser on that host, starting at that host's home directory. Selecting a folder previews its subdirectories, clicking the path bar lets you jump to another path, and **Open** records the directory the browser shows. A missing directory or an unreachable execution host is reported in the browser's error notice.

The project in this window does not move: the file tree, terminals, and diffs keep showing the checkout on the local machine, and the Session keeps its local directory. What changes is where tool calls execute. Files, shell commands, and searches then run on the chosen execution host with that host's filesystem and permissions. On a host where the command sandbox cannot start, shell commands run only with **Full access**.

The bundle brings everything the option needs: it adds the execution hosts, connects to them over SSH, and runs the Session's tool calls on the chosen one. Each concrete `Host` entry of your SSH configuration, `~/.ssh/config`, becomes an execution host named after it, so `Host dev` appears as **dev**. The destination needs an SSH server and a supported login shell. Its host key must already be trusted, for example from an earlier `ssh` connection. The provider uses a compatible Node on the destination's `PATH`, and installs Node for recognized targets when there is none.

Only a person chooses the execution host, in this option; the model cannot switch hosts by itself. Choose **Local machine** in the same menu to bring the Session's tool calls back; a Session that has already started and cannot change them says so instead, and a new Session can choose an execution host.

**Plugins** has no card for this bundle: it is enabled in the profile's configuration.
