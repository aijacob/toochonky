# Security

toochonky opens files from strangers, so a file that makes it crash, hang or run something is a security problem.

Please report it to aijacob@oldport.ae instead of opening an issue, and describe how to make such a file. Don't send private documents. You will get an answer within a few days.

The web page sends nothing anywhere. Its content security policy only lets it load its own parts, and `test/browser/click.mjs` checks that no request goes to another address.
