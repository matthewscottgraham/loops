/* A game in miniature: load a bank, fire a signal, hear something. */
#include "../include/loops.h"

#include <stdio.h>
#include <stdlib.h>

#define CHECK(that)                                             \
    if (!(that)) {                                              \
        fprintf(stderr, "line %d: %s\n", __LINE__, #that);      \
        return 1;                                               \
    }

static float out[512 * 6];

static float loudest(LoopsRuntime *loops, uint32_t channels, int blocks, int from, int to) {
    float most = 0;
    for (int b = 0; b < blocks; b++) {
        for (int i = 0; i < 512 * 6; i++) out[i] = 0;
        loops_render(loops, out, 512, channels);
        for (int i = 0; i < 512; i++)
            for (int c = from; c < to; c++) {
                float s = out[i * (int)channels + c];
                if (s < 0) s = -s;
                if (s > most) most = s;
            }
    }
    return most;
}

int main(int argc, char **argv) {
    CHECK(argc == 2);
    FILE *f = fopen(argv[1], "rb");
    CHECK(f);
    fseek(f, 0, SEEK_END);
    size_t len = (size_t)ftell(f);
    rewind(f);
    uint8_t *bytes = malloc(len);
    CHECK(bytes && fread(bytes, 1, len, f) == len);
    fclose(f);

    CHECK(loops_create(1) == NULL);
    LoopsRuntime *loops = loops_create(48000);
    CHECK(loops);
    CHECK(loops_signal_id(loops, "explore") == -1);
    CHECK(loops_load_bank(loops, NULL, 5) == LOOPS_BAD_ARGUMENT);
    CHECK(loops_load_bank(loops, bytes, 40) == LOOPS_DAMAGED);
    CHECK(loops_load_bank(loops, bytes, len) == LOOPS_OK);
    bytes[8] = 99;
    CHECK(loops_load_bank(loops, bytes, len) == LOOPS_NEWER);
    free(bytes);

    int32_t explore = loops_signal_id(loops, "explore");
    int32_t town = loops_song_id(loops, "Town");
    CHECK(explore >= 0 && town >= 0);
    CHECK(loops_parameter_id(loops, "Danger") == 0);
    CHECK(loops_section_id(loops, town, "Loop") == 1);
    CHECK(loops_section_id(loops, 99, "Loop") == -1 && loops_section_id(loops, town, "\xff") == -1);

    loops_signal(loops, explore);
    loops_set_parameter(loops, 0, 0.5f);
    CHECK(loudest(loops, 2, 40, 0, 2) > 0.01f);
    CHECK(loudest(loops, 1, 40, 0, 1) > 0.01f);
    CHECK(loudest(loops, 6, 40, 0, 2) > 0.01f);
    CHECK(loudest(loops, 6, 40, 2, 6) == 0);

    LoopsEvent events[3];
    CHECK(loops_poll_events(loops, events, 3) == 3);
    CHECK(events[0].kind == LOOPS_SIGNAL_HANDLED && events[0].signal == explore && events[0].song == -1);
    CHECK(events[1].kind == LOOPS_SONG_STARTED && events[1].song == town);
    CHECK(events[2].kind == LOOPS_SECTION_STARTED && events[2].section == 0);
    CHECK(loops_poll_events(loops, events, 1) == 1);
    CHECK(events[0].kind == LOOPS_BEAT_PASSED && events[0].bar == 1 && events[0].beat == 1);

    /* Added to what's there. */
    loops_set_paused(loops, 1);
    loudest(loops, 2, 4, 0, 2);
    CHECK(loudest(loops, 2, 4, 0, 2) == 0);
    out[7] = 0.5f;
    loops_render(loops, out, 512, 2);
    CHECK(out[7] == 0.5f);
    loops_set_paused(loops, 0);
    loops_play_song(loops, town, LOOPS_NOW, 0.5f);
    loops_play_song(loops, town, 42, 0);
    loops_play_song(loops, -5, LOOPS_BAR, 0);
    loops_stop(loops, 0);

    /* Nonsense does nothing. */
    loops_signal(loops, -1);
    loops_signal(loops, 1000);
    loops_set_parameter(loops, 1000, 1);
    loops_render(loops, NULL, 512, 2);
    loops_render(loops, out, 0, 0);
    loops_signal(NULL, 0);
    loops_render(NULL, out, 512, 2);
    CHECK(loops_poll_events(NULL, events, 3) == 0 && loops_poll_events(loops, NULL, 3) == 0);
    loops_destroy(NULL);
    loops_destroy(loops);
    puts("ok");
    return 0;
}
