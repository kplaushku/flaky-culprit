# Security

Report a vulnerability through GitHub private vulnerability reporting: the "Report a vulnerability" button on the
Security tab of this repository. In scope is anything that makes flaky-culprit run a command, delete a file or change a
repository beyond what its documentation says. The setup and test commands you pass run with your own permissions on
every commit in the range, so what those commits do is out of scope: do not point the tool at history you do not trust.
