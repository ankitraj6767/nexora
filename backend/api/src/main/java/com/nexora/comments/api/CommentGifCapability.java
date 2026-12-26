package com.nexora.comments.api;

/** Whether initiating a new GIF comment is enabled on this compatible deployment. */
public interface CommentGifCapability {
    boolean available();
}
