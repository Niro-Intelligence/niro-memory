package com.example;

public class ParseCoordinator {

    public void parseChangedFiles(BuildContext ctx) {
        for (Path p : unchangedByMtime) {
            reparse(p);
        }
    }

    public void parseChangedFiles(BuildContext ctx, Set<String> only) {
        reparse(only);
    }
}
