#ifndef NORTHSTAR_BRIDGE_H
#define NORTHSTAR_BRIDGE_H

#include <stddef.h>

typedef struct {
    int exit_code;
    // Owned by the caller. NULL when the engine failed.
    char *output;
    size_t length;
} NorthstarReply;

/// Runs the embedded engine once on UTF-8 input.
NorthstarReply northstar_answer(const char *input, size_t length);

#endif
