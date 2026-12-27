package com.nexora.messaging.domain;
import com.nexora.messaging.infrastructure.*;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.*;
import com.nexora.socialgraph.api.*;
import org.junit.jupiter.api.Test;
import java.time.Instant;
import java.util.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class PresencePrivacyTest {
 final UUID viewer=UUID.randomUUID(),subject=UUID.randomUUID();
 final Instant now=Instant.parse("2026-12-27T12:00:00Z");
 final PrivacyDecisionService privacy=mock(PrivacyDecisionService.class);
 final PresenceStore store=mock(PresenceStore.class);
 final NexoraPrincipal actor=new NexoraPrincipal(viewer,UUID.randomUUID(),Set.of(),Set.of(),
     NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
 final PresenceService service=new PresenceService(store,mock(ParticipantRepository.class),mock(ConversationMembership.class),privacy);

 PrivacySettings settings(UUID id,PrivacyLevel online,PrivacyLevel last) {
  Map<PrivacySetting,Object> values=new EnumMap<>(PrivacySetting.class);
  values.putAll(PrivacySettings.defaults(id,false).values());
  values.put(PrivacySetting.SHOW_ONLINE_STATUS,online);values.put(PrivacySetting.SHOW_LAST_ACTIVE,last);
  return new PrivacySettings(id,values,Set.of(PrivacySetting.SHOW_ONLINE_STATUS.key(),PrivacySetting.SHOW_LAST_ACTIVE.key()),false);
 }
 void scenario(PrivacyLevel ownOnline, PrivacyLevel targetOnline,PrivacyLevel targetLast,boolean blocked,boolean restricted){
  var own=settings(viewer,ownOnline,PrivacyLevel.NO_ONE);var target=settings(subject,targetOnline,targetLast);
  when(privacy.settingsOf(viewer)).thenReturn(own);
  when(privacy.settingsOf(subject)).thenReturn(target);
  when(privacy.settingsOf(anyCollection())).thenAnswer(inv->{Collection<UUID> ids=inv.getArgument(0);Map<UUID,PrivacySettings> result=new HashMap<>();if(ids.contains(viewer))result.put(viewer,own);if(ids.contains(subject))result.put(subject,target);return result;});
  when(privacy.relationshipFor(actor,subject)).thenReturn(new Relationship(viewer,subject,false,blocked,true,true,true,false,false,restricted,-1));
  when(store.presenceOf(anyCollection())).thenReturn(Map.of(subject,new PresenceStore.Presence(true,now)));
 }
 PresenceService.Presence result(){return service.presenceOf(actor,List.of(subject)).get(subject);}
 @Test void ownNoOneCannotObserveOthersOnline(){
  scenario(PrivacyLevel.NO_ONE,PrivacyLevel.EVERYONE,PrivacyLevel.NO_ONE,false,false);
  assertThat(result()).isEqualTo(PresenceService.Presence.hidden());
 }
 @Test void ordinaryFriendsRetainOnlineAndSeparateLastActiveSetting(){
  scenario(PrivacyLevel.FRIENDS,PrivacyLevel.FRIENDS,PrivacyLevel.NO_ONE,false,false);
  assertThat(result()).isEqualTo(new PresenceService.Presence(true,null,true));
 }
 @Test void bidirectionalBlockHidesBothFields(){
  scenario(PrivacyLevel.FRIENDS,PrivacyLevel.EVERYONE,PrivacyLevel.EVERYONE,true,false);
  assertThat(result()).isEqualTo(PresenceService.Presence.hidden());
 }
 @Test void currentRestrictHidesBothFields(){
  scenario(PrivacyLevel.FRIENDS,PrivacyLevel.EVERYONE,PrivacyLevel.EVERYONE,false,true);
  assertThat(result()).isEqualTo(PresenceService.Presence.hidden());
 }
 @Test void ownerCanIndependentlyShareLastActiveWithoutOnline(){
  scenario(PrivacyLevel.FRIENDS,PrivacyLevel.NO_ONE,PrivacyLevel.EVERYONE,false,false);
  assertThat(result()).isEqualTo(new PresenceService.Presence(false,now,false));
 }
 @Test void viewerOptOutDoesNotInventLastActiveReciprocity(){
  scenario(PrivacyLevel.NO_ONE,PrivacyLevel.EVERYONE,PrivacyLevel.EVERYONE,false,false);
  assertThat(result()).isEqualTo(new PresenceService.Presence(false,now,false));
 }
 @Test void onlineAuthorizationNeverReadsActivityAndCurrentOptOutIsRevocable(){
  scenario(PrivacyLevel.FRIENDS,PrivacyLevel.EVERYONE,PrivacyLevel.NO_ONE,false,false);
  assertThat(service.canSeeOnline(actor,subject)).isTrue();
  scenario(PrivacyLevel.NO_ONE,PrivacyLevel.EVERYONE,PrivacyLevel.NO_ONE,false,false);
  assertThat(service.canSeeOnline(actor,subject)).isFalse();
  scenario(PrivacyLevel.FRIENDS,PrivacyLevel.NO_ONE,PrivacyLevel.EVERYONE,false,false);
  assertThat(service.canSeeOnline(actor,subject)).isFalse();
  verifyNoInteractions(store);
 }
 @Test void missingViewerSettingsWithholdsOnlineWithoutGrantingUnknownSubject(){
  scenario(PrivacyLevel.FRIENDS,PrivacyLevel.EVERYONE,PrivacyLevel.NO_ONE,false,false);
  when(privacy.settingsOf(anyCollection())).thenReturn(Map.of(subject,settings(subject,PrivacyLevel.EVERYONE,PrivacyLevel.NO_ONE)));
  assertThat(result()).isEqualTo(PresenceService.Presence.hidden());
  when(privacy.settingsOf(anyCollection())).thenReturn(Map.of());
  assertThat(service.canSeeOnline(actor,subject)).isFalse();
  verifyNoInteractions(store);
 }
}
