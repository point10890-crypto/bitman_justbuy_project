package com.bitman.justbuy.controller;

import com.bitman.justbuy.dto.AuthRequest;
import com.bitman.justbuy.dto.AuthResponse;
import com.bitman.justbuy.dto.ChangePasswordRequest;
import com.bitman.justbuy.dto.RegisterRequest;
import com.bitman.justbuy.dto.UpdateProfileRequest;
import com.bitman.justbuy.dto.UserDto;
import com.bitman.justbuy.service.AuthService;
import com.bitman.justbuy.service.FormulaProbeAccess;
import jakarta.validation.Valid;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final AuthService authService;
    private final SubscriptionAccessGuard guard;

    public AuthController(AuthService authService, SubscriptionAccessGuard guard) {
        this.authService = authService;
        this.guard = guard;
    }

    @PostMapping("/register")
    public ResponseEntity<AuthResponse> register(@Valid @RequestBody RegisterRequest request) {
        return ResponseEntity.ok(authService.register(request));
    }

    @PostMapping("/login")
    public ResponseEntity<AuthResponse> login(@Valid @RequestBody AuthRequest request) {
        return ResponseEntity.ok(authService.login(request));
    }

    @GetMapping("/me")
    public ResponseEntity<UserDto> me(@AuthenticationPrincipal UUID userId, Authentication authentication) {
        if (authentication.getAuthorities().stream().anyMatch(a -> FormulaProbeAccess.AUTHORITY.equals(a.getAuthority()))) {
            guard.requirePro(userId);
            // Never expose the real owner's identity or trigger account writes during a probe.
            var view = new UserDto(new UUID(0, 0), "", "Formula Probe", "USER", "PRO",
                null, null, null, null, null, null, null, false, null);
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(view);
        }
        return ResponseEntity.ok(authService.getCurrentUser(userId));
    }

    @PutMapping("/me/profile")
    public ResponseEntity<UserDto> updateProfile(@AuthenticationPrincipal UUID userId,
                                                  @Valid @RequestBody UpdateProfileRequest request) {
        return ResponseEntity.ok(authService.updateProfile(userId, request.name()));
    }

    @PutMapping("/me/password")
    public ResponseEntity<Map<String, String>> changePassword(@AuthenticationPrincipal UUID userId,
                                                               @Valid @RequestBody ChangePasswordRequest request) {
        authService.changePassword(userId, request.currentPassword(), request.newPassword());
        return ResponseEntity.ok(Map.of("message", "비밀번호가 변경되었습니다."));
    }
}
