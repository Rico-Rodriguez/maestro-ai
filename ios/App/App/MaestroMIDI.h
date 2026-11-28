#import <CoreMIDI/CoreMIDI.h>

// Ask Core MIDI for MIDI 1.0 Universal MIDI Packets. Each channel message
// then has its own status even when the instrument uses running status.
static inline OSStatus MaestroCreateMIDIInput(MIDIClientRef client, MIDIPortRef *port,
        void (^receive)(void *, UInt8, UInt8, UInt8)) {
    return MIDIInputPortCreateWithProtocol(client, CFSTR("MaestroAIIn"), kMIDIProtocol_1_0, port,
        ^(const MIDIEventList *list, void *source) {
            // UMP message types 0x0 through 0xf have fixed lengths in 32-bit words.
            static const UInt8 wordCounts[16] = {1,1,1,2,2,4,1,1,2,2,2,3,3,4,4,4};
            const MIDIEventPacket *packet = &list->packet[0];
            for (UInt32 i = 0; i < list->numPackets; ++i) {
                for (UInt32 j = 0; j < packet->wordCount;) {
                    UInt32 word = packet->words[j];
                    UInt8 type = word >> 28;
                    if (type == 2) {
                        UInt8 status = (word >> 16) & 0xff;
                        UInt8 kind = status >> 4;
                        if (kind == 8 || kind == 9 || kind == 11)
                            receive(source, status, (word >> 8) & 0x7f, word & 0x7f);
                    }
                    j += wordCounts[type];
                }
                packet = MIDIEventPacketNext(packet);
            }
        });
}
